//! 会话建立。
//!
//! 慢操作（DNS、拨号、保存对话框、串口打开）都在不持有会话表锁的情况下完成；最后
//! 再短暂持有 Registry 锁检查容量与 stopped 并插入 Connection。SharedFiles 在这里
//! 登记 catalog/raw/parts，随后由 Registry.files 持有，供导出保护与关闭清理使用。
use super::ports::list;
use super::screen::{Display, Screen};
use super::state::Sessions;
use super::transport::{spawn_worker, Connection};
use super::{new_log, resolve_port, scrollback_preferences, Result, MAX_SESSIONS};
use crate::journal::{self, Journal, SharedFiles};
use crate::transport::{Endpoint, Transport};
use crate::{err, is_smoke, measure_idle};
use scx_terminal_core::EmbeddedTerminal;
use std::{
    io::{self, BufWriter, Write},
    sync::{
        atomic::{AtomicU32, Ordering},
        Arc,
    },
};
use tauri::{AppHandle, State};
use tauri_plugin_dialog::DialogExt;

static NEXT: AtomicU32 = AtomicU32::new(1);

#[tauri::command]
#[allow(clippy::too_many_arguments)] // IPC 的独立操作标志不能随连接配置持久化。
pub async fn session_open(
    app: AppHandle,
    state: State<'_, Sessions>,
    endpoint: Endpoint,
    manual: Option<bool>,
    history: Option<i32>,
    max_display_text: Option<u32>,
    record: bool,
    journal: Option<journal::Options>,
    size: [u32; 2],
) -> Result<u32> {
    #[cfg(not(target_os = "linux"))]
    let _ = manual;
    let [cols, rows] = size;
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = crate::upgrade::ACTIVITY
            .try_read()
            .map_err(|_| "正在安装升级")?;
        if measure_idle() {
            return Err("不能建立连接".into());
        }
        if state.lock().map_err(err)?.active.len() >= MAX_SESSIONS {
            return Err(format!("最多同时连接 {MAX_SESSIONS} 路"));
        }
        let (history, max_display_text) = scrollback_preferences(history, max_display_text);
        let grid = EmbeddedTerminal::with_scrollback(history, max_display_text).map_err(err)?;
        let sample = if record && is_smoke() {
            Some(tempfile::tempdir().map_err(err)?)
        } else {
            None
        };
        let path = if let Some(dir) = &sample {
            Some(dir.path().join("rx.log"))
        } else if record {
            Some(
                app.dialog()
                    .file()
                    .set_file_name("serial.log")
                    .blocking_save_file()
                    .ok_or("已取消保存")?
                    .into_path()
                    .map_err(err)?,
            )
        } else {
            None
        };
        // DNS、拨号和文件选择都不持有会话表锁，慢连接不会阻塞其他终端。
        let size = (cols.clamp(2, 512), rows.clamp(1, 256));
        let codec = match &endpoint {
            Endpoint::Serial { params, .. } => crate::serial::Codec::new(params)?,
            Endpoint::Telnet { encoding, .. } => crate::serial::Codec::telnet(encoding)?,
            _ => Default::default(),
        };
        let files = SharedFiles::default();
        files.lock().unwrap().raw = path.clone();
        let log_port = match &endpoint {
            Endpoint::Serial { name, .. } => Some(name.clone()),
            Endpoint::Tcp { host, port }
            | Endpoint::Udp { host, port }
            | Endpoint::Telnet { host, port, .. }
            | Endpoint::Ssh { host, port, .. } => Some(format!("{host}-{port}")),
            Endpoint::Loop if is_smoke() => Some("loop".into()),
            _ => None,
        };
        let keep_recent = matches!(&endpoint, Endpoint::Serial { .. });
        let capture_allowed = !matches!(&endpoint, Endpoint::Ssh { .. } | Endpoint::Telnet { .. });
        let port = match endpoint {
            Endpoint::Serial { name, baud, params } => {
                let ports = list()?;
                let path = resolve_port(&name, &ports)
                    .ok_or_else(|| format!("串口 {name} 已离线，请刷新设备"))?;
                let target = ports.iter().find(|p| p.path == path).ok_or("串口不可用")?;
                let dev = params
                    .open(target, baud, &crate::profiles::directory(&app)?, list)
                    .map_err(|e| {
                        #[cfg(target_os = "linux")]
                        let e = crate::linux_serial::explain(&app, &path, e, manual == Some(true));
                        format!("打开串口 {name} 失败：{e}")
                    })?;
                Some(Transport::Serial(Box::new(dev)))
            }
            other => other.open(|pass| crate::ssh::Auth::select(&app, pass), size)?,
        };
        let mut slot = state.lock().map_err(err)?;
        if slot.stopped || slot.active.len() >= MAX_SESSIONS {
            return Err("窗口已关闭或连接已满".into());
        }
        let out: Box<dyn Write + Send> = match path {
            Some(p) => Box::new(BufWriter::with_capacity(65536, new_log(&p).map_err(err)?)),
            None => Box::new(io::sink()),
        };
        let config_root = crate::profiles::directory(&app)?;
        files.lock().map_err(err)?.catalog = Some(config_root.clone());
        let journal = match (journal, log_port) {
            (Some(options), Some(name)) => Some(
                {
                    let dir = if options.enabled {
                        crate::maintenance::logs(&config_root)?
                    } else {
                        config_root.clone()
                    };
                    Journal::new(options, files.clone(), &dir, &name)
                }
                .map_err(err)?,
            ),
            _ => None,
        };
        let mut initial = Screen::new(grid, journal, codec, keep_recent);
        initial.capture_allowed = capture_allowed;
        initial.grid.resize(cols, rows);
        let screen = Arc::new(Display::new(initial));
        let (sender, worker) = spawn_worker(port, screen.clone(), out)?;
        let id = NEXT.fetch_add(1, Ordering::Relaxed);
        slot.files.insert(id, files);
        slot.active.insert(
            id,
            Connection {
                screen,
                sender,
                order: Default::default(),
                worker,
                sample,
            },
        );
        Ok(id)
    })
    .await
    .map_err(err)?
}
