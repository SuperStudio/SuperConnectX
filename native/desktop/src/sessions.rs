//! 多协议连接。原始字节只在 Rust 线程中流动，WebView 按版本拉取可见帧。
use super::{err, is_smoke, measure_idle};
use crate::journal::{self, Journal, SharedFiles};
use crate::serial::Update;
use crate::transport::{Endpoint, Transport, WAIT};
use scx_terminal_core::EmbeddedTerminal;
use serde::Serialize;
use std::collections::HashMap;
use std::{
    io::{self, BufWriter, Write},
    path::Path,
    sync::{
        atomic::{AtomicU32, Ordering},
        mpsc::{self, Receiver, SyncSender, TryRecvError},
        Arc, Condvar, Mutex,
    },
    thread::{self, JoinHandle},
    time::{Duration, Instant},
};
use tauri::{AppHandle, State};
use tauri_plugin_dialog::DialogExt;

const MAX_SESSIONS: usize = 32;
// 与设置页新安装默认档位一致；偏好正常路径由界面显式传入，缺失时保留可控内存回退。
const DEFAULT_HISTORY: i32 = 3_000;
const DEFAULT_MAX_DISPLAY_TEXT: u32 = 30;

fn scrollback_preferences(history: Option<i32>, max_display_text: Option<u32>) -> (i32, u32) {
    (
        history.unwrap_or(DEFAULT_HISTORY),
        max_display_text.unwrap_or(DEFAULT_MAX_DISPLAY_TEXT),
    )
}

static NEXT: AtomicU32 = AtomicU32::new(1);
type Result<T> = std::result::Result<T, String>;
#[derive(Default)]
pub struct Registry {
    active: HashMap<u32, Connection>,
    stopped: bool,
    pub(crate) files: HashMap<u32, SharedFiles>,
}
pub type Sessions = Arc<Mutex<Registry>>;
pub fn protected_files(state: &Sessions) -> Result<std::collections::HashSet<std::path::PathBuf>> {
    let registry = state.lock().map_err(err)?;
    let mut paths = std::collections::HashSet::new();
    for handle in registry.files.values() {
        let files = handle.lock().map_err(err)?;
        paths.extend(files.parts.iter().chain(&files.raw).cloned());
    }
    Ok(paths)
}
pub fn has_active(state: &Sessions) -> Result<bool> {
    Ok(!state.lock().map_err(err)?.active.is_empty())
}

#[derive(Default)]
struct Screen {
    grid: EmbeddedTerminal,
    journal: Option<Journal>,
    redaction: crate::redaction::InputGuard,
    // 仅串口保留最近 64 KiB，供用户按需查看原始接收快照。
    recent: Option<std::collections::VecDeque<u8>>,
    codec: crate::serial::Codec,
    mcp_reply: Option<SyncSender<Vec<u8>>>,
    // 接收队列满时发送端会提前释放。等待端退出前不能让下一个请求占用同一槽位。
    mcp_waiting: bool,
    app_cursor: bool,
    bracketed: bool,
    revision: u64,
    rx: u64,
    tx: u64,
    error: Option<String>,
}
#[derive(Serialize)]
pub struct Frame {
    alternate: bool,
    // 搜索和选区坐标属于当前网格。日志模式没有网格，不增加日志帧的数据量。
    #[serde(skip_serializing_if = "Option::is_none")]
    size: Option<(u32, u32)>,
    #[serde(skip_serializing_if = "Option::is_none")]
    lines: Option<Vec<journal::Line>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    highlight: Option<[i32; 2]>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    hits: Vec<[i32; 2]>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    wrapped: Vec<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    oldest: Option<u64>,
    app_cursor: bool,
    bracketed: bool,
    revision: u64,
    rx: u64,
    tx: u64,
    error: Option<String>,
    x: i32,
    y: i32,
    offset: u32,
    spans: Vec<u32>,
    text: String,
}
impl Screen {
    fn receive(&mut self, data: &[u8]) -> io::Result<()> {
        // 串口设备可能会回显输入，禁止把 VT 查询的应答自动写回设备。
        if let Some(window) = &mut self.recent {
            append_recent(window, data);
        }
        let decoded = self.codec.display(data);
        self.redaction.observe(data);
        if let Some(j) = &mut self.journal {
            j.receive(decoded)?;
        }
        // 只有等待命令应答时才复制新接收的字节，队列拥塞不能阻塞真实采集。
        if let Some(sender) = &self.mcp_reply {
            if sender.try_send(decoded.to_vec()).is_err() {
                self.mcp_reply = None;
            }
        }
        let modes = self.grid.write(decoded);
        self.app_cursor = modes.app_cursor;
        self.bracketed = modes.bracketed;
        self.rx += data.len() as u64;
        self.revision += 1;
        Ok(())
    }
    fn frame(&self, seen: u64, after: Option<u64>) -> Option<Frame> {
        if self.revision == seen {
            return None;
        }
        let lines = after.and_then(|seq| self.journal.as_ref().map(|j| j.after(seq)));
        if let Some(lines) = lines {
            return Some(Frame {
                alternate: false,
                size: None,
                lines: Some(lines),
                highlight: None,
                hits: Vec::new(),
                wrapped: Vec::new(),
                oldest: self.journal.as_ref().and_then(Journal::first_seq),
                app_cursor: false,
                bracketed: false,
                revision: self.revision,
                rx: self.rx,
                tx: self.tx,
                error: self.error.clone(),
                x: -1,
                y: -1,
                offset: 0,
                spans: vec![],
                text: String::new(),
            });
        }
        let f = self.grid.render_frame();
        Some(Frame {
            alternate: self.grid.alternate(),
            size: Some(self.grid.size()),
            lines: None,
            highlight: self.grid.highlight(),
            hits: self.grid.visible_hits(),
            wrapped: self.grid.wrapped_rows(),
            oldest: None,
            app_cursor: self.app_cursor,
            bracketed: self.bracketed,
            revision: self.revision,
            rx: self.rx,
            tx: self.tx,
            error: self.error.clone(),
            x: f.x,
            y: f.y,
            offset: f.offset,
            spans: f.spans,
            text: f.text,
        })
    }
}

// 空闲时挂起一次读帧请求，收到数据、改变视口或断开时唤醒，不持有连接表锁。
#[derive(Default)]
struct Display {
    state: Mutex<Screen>,
    changed: Condvar,
}
impl Display {
    fn snapshot(&self, seen: u64, wait: bool, after: Option<u64>) -> Result<Option<Frame>> {
        let mut guard = self.state.lock().map_err(err)?;
        if wait && guard.revision == seen {
            guard = self
                .changed
                .wait_timeout_while(guard, Duration::from_secs(1), |s| s.revision == seen)
                .map_err(err)?
                .0;
        }
        Ok(guard.frame(seen, after))
    }
}
// 收到驱动写入成功的回执后再更新“已发送”，写入失败时通道关闭唤醒等待者。
struct Packet {
    direct: bool,
    data: Vec<u8>,
    text: Option<String>,
    done: tokio::sync::oneshot::Sender<bool>,
}
fn confirm(packet: Packet, screen: &Display) -> io::Result<()> {
    // 只在写成功后推进输入状态。HEX 走原始字节路径，不当作逐键输入。
    let mut s = screen.state.lock().unwrap();
    let masked = packet
        .text
        .as_deref()
        .is_some_and(|text| s.redaction.mask(text));
    if let Some(j) = s.journal.as_mut().filter(|_| !packet.direct) {
        let label = match packet.text {
            Some(_) if masked => "***".to_owned(),
            Some(text) => text.trim_end_matches(['\r', '\n']).to_owned(),
            None => packet
                .data
                .iter()
                .map(|x| format!("{x:02X}"))
                .collect::<Vec<_>>()
                .join(" "),
        };
        j.sent(label)?;
        s.revision += 1;
        screen.changed.notify_all();
    }
    let _ = packet.done.send(masked);
    Ok(())
}
// 参数更新和写入共用同一个端口线程。分段发送尚未结束时，不在半包中途切换速率。
enum Work {
    Send(Packet),
    Configure(Update, tokio::sync::oneshot::Sender<Result<()>>),
}

fn configure(update: Update, port: Option<&mut Transport>, screen: &Display) -> Result<()> {
    if !matches!(port, Some(Transport::Serial(_)))
        && !(is_smoke() && port.is_none() && screen.state.lock().map_err(err)?.journal.is_some())
    {
        return Err("仅串口会话可以调整串口参数".into());
    }
    match update {
        Update::PacketTimeout(ms) => screen
            .state
            .lock()
            .map_err(err)?
            .journal
            .as_mut()
            .ok_or("缺少串口日志")?
            .set_packet_timeout(ms),
        Update::Encoding(value) => screen.state.lock().map_err(err)?.codec.set_encoding(value),
        Update::HexDisplayMode(enabled) => {
            screen.state.lock().map_err(err)?.codec.set_hex(enabled);
            Ok(())
        }
        hardware => match port {
            Some(Transport::Serial(driver)) => driver.apply(hardware),
            _ => Err("内存回环没有硬件驱动".into()),
        },
    }
}
pub struct Connection {
    screen: Arc<Display>,
    sender: SyncSender<Work>,
    // 只串行化本会话的编码和入队，其他连接以及接收线程不等待这个锁。
    order: Arc<tokio::sync::Mutex<()>>,
    worker: JoinHandle<io::Result<()>>,
    sample: Option<tempfile::TempDir>,
}

pub(crate) use scx_core::capture::create as new_log;

// 同一线程串行处理读写，避免复制端口句柄。写队列有界，每轮最多处理一个请求。
fn run(
    mut port: Option<Transport>,
    queue: Receiver<Work>,
    screen: &Display,
    out: &mut impl Write,
) -> io::Result<()> {
    // UDP 保留整个数据报，其他连接维持原来的接收区大小。
    let mut buffer = vec![
        0u8;
        if matches!(port, Some(Transport::Udp(_))) {
            65536
        } else {
            16384
        }
    ];
    let mut last = Instant::now();
    let mut dirty = false;
    let mut pending: Option<Packet> = None;
    let mut sent = 0;
    loop {
        let data = if let Some(p) = port.as_mut() {
            // macOS PTY 双向缓冲区都可能填满。大包一次写完再读，会与回显端互相等待。
            // 每轮只写一小段，并按实际写入量推进游标，让接收方向也能持续排空。
            if pending.is_none() {
                match queue.try_recv() {
                    Ok(Work::Configure(update, reply)) => {
                        let _ = reply.send(configure(update, Some(p), screen));
                    }
                    Ok(Work::Send(bytes)) => {
                        pending = Some(bytes);
                        sent = 0;
                    }
                    Err(TryRecvError::Disconnected) => break,
                    Err(TryRecvError::Empty) => {}
                }
            }
            if let Some(packet) = pending.as_ref() {
                let n = p.send(&packet.data[sent..])?;
                if n == 0 {
                    return Err(io::Error::new(io::ErrorKind::WriteZero, "写入中断"));
                }
                sent += n;
                let mut s = screen.state.lock().unwrap();
                s.tx += n as u64;
                s.revision += 1;
                screen.changed.notify_all();
                drop(s);
                if sent == packet.data.len() {
                    confirm(pending.take().unwrap(), screen)?;
                }
            }
            if let Transport::Ssh(shell) = p {
                let size = screen.state.lock().unwrap().grid.size();
                shell.resize(size)?;
            }
            match p.receive(&mut buffer) {
                Ok(n) => &buffer[..n],
                Err(e)
                    if matches!(
                        e.kind(),
                        io::ErrorKind::TimedOut
                            | io::ErrorKind::Interrupted
                            | io::ErrorKind::WouldBlock
                    ) =>
                {
                    &[]
                }
                Err(e) => return Err(e),
            }
        } else {
            // 内存回环不占用硬件，空闲时阻塞等待发送或定时刷盘。
            let message = if dirty {
                queue.recv_timeout(WAIT)
            } else {
                queue
                    .recv()
                    .map_err(|_| mpsc::RecvTimeoutError::Disconnected)
            };
            match message {
                Ok(Work::Configure(update, reply)) => {
                    let _ = reply.send(configure(update, None, screen));
                    &[]
                }
                Ok(Work::Send(bytes)) => {
                    let len = bytes.data.len();
                    buffer[..len].copy_from_slice(&bytes.data);
                    screen.state.lock().unwrap().tx += len as u64;
                    confirm(bytes, screen)?;
                    &buffer[..len]
                }
                Err(mpsc::RecvTimeoutError::Disconnected) => break,
                Err(mpsc::RecvTimeoutError::Timeout) => &[],
            }
        };
        if !data.is_empty() {
            out.write_all(data)?;
            dirty = true;
            screen.state.lock().unwrap().receive(data)?;
            screen.changed.notify_all();
        }
        {
            let mut s = screen.state.lock().unwrap();
            if let Some(j) = &mut s.journal {
                if j.tick()? {
                    s.revision += 1;
                    screen.changed.notify_all();
                }
            }
        }
        if dirty && last.elapsed() >= Duration::from_millis(250) {
            out.flush()?;
            last = Instant::now();
            dirty = false;
        }
    }
    Ok(())
}

pub(crate) use scx_core::ports::resolve_port;
use scx_core::ports::{AliasCache, Port, Scan};

#[tauri::command]
pub async fn serial_ports(app: AppHandle) -> Result<Scan> {
    tauri::async_runtime::spawn_blocking(move || {
        static CACHE: std::sync::LazyLock<Mutex<AliasCache>> =
            std::sync::LazyLock::new(Default::default);
        let ports = list()?;
        let dir = crate::profiles::directory(&app)?;
        let legacy = crate::desktop_ui::legacy_dir(&app)?;
        let mut cache = CACHE.lock().map_err(err)?;
        Ok(Scan::collect(
            ports,
            (!measure_idle()).then_some((&dir, &legacy)),
            !is_smoke() && !measure_idle(),
            &mut cache,
        ))
    })
    .await
    .map_err(err)?
}
pub(crate) fn list() -> Result<Vec<Port>> {
    if is_smoke() || measure_idle() {
        // 隐藏测试只能使用父进程建立的伪串口，绝不枚举用户设备。
        if is_smoke() && cfg!(unix) {
            let path = std::env::var("SCX_LAB_PTY").map_err(err)?;
            let prefix = if cfg!(target_os = "macos") {
                "/dev/ttys"
            } else {
                "/dev/pts/"
            };
            if !path
                .strip_prefix(prefix)
                .is_some_and(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()))
            {
                return Err("无效伪串口".into());
            }
            return Ok(vec![Port {
                path,
                ..Default::default()
            }]);
        }
        return Ok(vec![]);
    }
    scx_core::ports::system_ports()
}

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
        let mut out: Box<dyn Write + Send> = match path {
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
        let mut initial = Screen {
            recent: keep_recent.then(Default::default),
            journal,
            codec,
            grid,
            revision: 1,
            ..Default::default()
        };
        initial.grid.resize(cols, rows);
        let screen = Arc::new(Display {
            state: Mutex::new(initial),
            ..Default::default()
        });
        let view = screen.clone();
        let (sender, receiver) = mpsc::sync_channel(16);
        let worker = thread::Builder::new()
            .name("terminal-rx".into())
            .spawn(move || {
                let result = run(port, receiver, &view, &mut out);
                view.state.lock().unwrap().mcp_reply = None;
                let flushed = out.flush();
                let logged = view
                    .state
                    .lock()
                    .unwrap()
                    .journal
                    .as_mut()
                    .map_or(Ok(()), Journal::finish);
                let result = result.and(flushed).and(logged);
                if let Err(e) = &result {
                    let mut s = view.state.lock().unwrap();
                    s.error = Some(e.to_string());
                    s.revision += 1;
                    view.changed.notify_all();
                }
                result
            })
            .map_err(err)?;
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

fn current<T>(
    state: &Sessions,
    id: u32,
    action: impl FnOnce(&Connection) -> Result<T>,
) -> Result<T> {
    let slot = state.lock().map_err(err)?;
    action(slot.active.get(&id).ok_or("连接已失效")?)
}

#[tauri::command]
pub async fn session_serial(state: State<'_, Sessions>, id: u32, update: Update) -> Result<()> {
    let order = current(&state, id, |c| Ok(c.order.clone()))?;
    let _guard = order.lock().await;
    let (done, ack) = tokio::sync::oneshot::channel();
    current(&state, id, |c| {
        c.sender
            .try_send(Work::Configure(update, done))
            .map_err(err)
    })?;
    // 等驱动返回后才允许后续文本按新编码入队。失败时继续用原连接，不重开端口。
    ack.await.map_err(|_| "连接已关闭，参数未生效".to_owned())?
}

#[tauri::command]
pub async fn session_send(
    state: State<'_, Sessions>,
    id: u32,
    data: Option<Vec<u8>>,
    text: Option<String>,
    direct: Option<bool>,
) -> Result<bool> {
    let order = current(&state, id, |c| Ok(c.order.clone()))?;
    let guard = order.lock().await;
    let data = match (data, text.as_deref()) {
        (Some(bytes), None) => bytes,
        (None, Some(text)) if text.len() <= 65536 => current(&state, id, |c| {
            c.screen.state.lock().map_err(err)?.codec.encode(text)
        })?,
        _ => return Err("请提供文本或字节数据".into()),
    };
    if data.is_empty() || data.len() > 16384 {
        return Err("每次发送 1 至 16384 字节".into());
    }
    let (done, ack) = tokio::sync::oneshot::channel();
    current(&state, id, |c| {
        c.sender
            .try_send(Work::Send(Packet {
                data,
                text,
                done,
                direct: direct.unwrap_or(false),
            }))
            .map_err(err)
    })?;
    drop(guard);
    ack.await
        .map_err(|_| "写入失败，请检查连接状态".to_string())
}

#[tauri::command]
pub fn mcp_read(
    state: State<'_, Sessions>,
    id: u32,
    max_lines: usize,
    max_bytes: usize,
) -> Result<(Vec<String>, bool)> {
    let display = current(&state, id, |c| Ok(c.screen.clone()))?;
    let screen = display.state.lock().map_err(err)?;
    let lines = max_lines.clamp(1, 10000);
    let bytes = max_bytes.clamp(1, 1024 * 1024);
    Ok(if let Some(j) = &screen.journal {
        j.tail(lines, bytes)
    } else {
        screen.grid.tail(lines, bytes)
    })
}

#[tauri::command]
pub async fn mcp_wait(
    state: State<'_, Sessions>,
    id: u32,
    text: Option<String>,
    data: Option<Vec<u8>>,
    pattern: String,
    regex: bool,
    timeout_ms: u64,
) -> Result<(Option<usize>, String)> {
    if pattern.is_empty() || pattern.len() > 2048 {
        return Err("应答匹配条件无效".into());
    }
    let expr = if regex {
        pattern
    } else {
        regex::escape(&pattern)
    };
    let matcher = regex::RegexBuilder::new(&expr)
        .size_limit(1024 * 1024)
        .build()
        .map_err(err)?;
    let display = current(&state, id, |c| Ok(c.screen.clone()))?;
    let (tx, rx) = mpsc::sync_channel(32);
    {
        let mut screen = display.state.lock().map_err(err)?;
        if screen.mcp_waiting {
            return Err("已有命令等待应答".into());
        }
        screen.mcp_waiting = true;
        screen.mcp_reply = Some(tx);
    }
    // 先订阅再发送，防止回环设备在写回执之前就返回结果。旧日志和本地发送回显不会命中。
    let result = async {
        session_send(state, id, data, text, None).await?;
        tauri::async_runtime::spawn_blocking(move || {
            let deadline = Instant::now() + Duration::from_millis(timeout_ms.clamp(1, 120000));
            let mut bytes = Vec::new();
            while let Some(wait) = deadline.checked_duration_since(Instant::now()) {
                match rx.recv_timeout(wait) {
                    Ok(data) => bytes.extend(data),
                    Err(mpsc::RecvTimeoutError::Timeout) => break,
                    Err(_) => return Err("会话结束或应答队列已满".to_owned()),
                }
                if bytes.len() > 65536 {
                    return Err("应答超过 64 KiB".to_owned());
                }
                let text = String::from_utf8_lossy(&bytes);
                if let Some(hit) = matcher.find(&text) {
                    let row = text.as_bytes()[..hit.start()]
                        .iter()
                        .filter(|&&n| n == b'\n')
                        .count();
                    return Ok((Some(row), text.into_owned()));
                }
            }
            Ok((None, String::from_utf8_lossy(&bytes).into_owned()))
        })
        .await
        .map_err(err)?
    }
    .await;
    let mut screen = display.state.lock().map_err(err)?;
    screen.mcp_reply = None;
    screen.mcp_waiting = false;
    result
}

fn append_recent(window: &mut std::collections::VecDeque<u8>, data: &[u8]) {
    const MAX: usize = 64 * 1024;
    let tail = &data[data.len().saturating_sub(MAX)..];
    window.drain(..(window.len() + tail.len()).saturating_sub(MAX));
    window.extend(tail)
}

#[test]
fn recent_bytes_keep_tail() {
    let mut window = std::collections::VecDeque::new();
    append_recent(&mut window, &[42; 70000]);
    append_recent(&mut window, &[0, 255]);
    assert_eq!(window.len(), 65536);
    assert_eq!(&window.make_contiguous()[65533..], &[42, 0, 255]);
}

#[tauri::command]
pub fn session_recent(state: State<'_, Sessions>, id: u32) -> Result<Vec<u8>> {
    let display = current(&state, id, |c| Ok(c.screen.clone()))?;
    let screen = display.state.lock().map_err(err)?;
    Ok(screen
        .recent
        .as_ref()
        .ok_or("仅串口支持接收快照")?
        .iter()
        .copied()
        .collect())
}

#[tauri::command]
pub async fn session_frame(
    state: State<'_, Sessions>,
    id: u32,
    seen: u64,
    wait: bool,
    after: Option<u64>,
) -> Result<Option<Frame>> {
    let screen = current(&state, id, |c| Ok(c.screen.clone()))?;
    tauri::async_runtime::spawn_blocking(move || screen.snapshot(seen, wait, after))
        .await
        .map_err(err)?
}

// 搜索只锁目标会话，其他设备的收发和断开操作不必等待。
#[tauri::command]
pub async fn session_find(
    state: State<'_, Sessions>,
    id: u32,
    query: String,
    sensitive: bool,
    index: i32,
    whole: Option<bool>,
    pattern: Option<bool>,
) -> Result<(usize, usize)> {
    let screen = current(&state, id, |c| Ok(c.screen.clone()))?;
    tauri::async_runtime::spawn_blocking(move || {
        let mut s = screen.state.lock().map_err(err)?;
        let result = s.grid.find_with(
            &query,
            sensitive,
            index,
            whole.unwrap_or(false),
            pattern.unwrap_or(false),
        );
        s.revision += 1;
        screen.changed.notify_all();
        result
    })
    .await
    .map_err(err)?
}

#[tauri::command]
pub async fn session_view(
    state: State<'_, Sessions>,
    id: u32,
    action: String,
    cols: u32,
    rows: u32,
    delta: i32,
) -> Result<()> {
    current(&state, id, |c| {
        let mut s = c.screen.state.lock().map_err(err)?;
        match action.as_str() {
            "resize" => s.grid.resize(cols, rows),
            "scroll" => s.grid.scroll(delta),
            "clear" => {
                s.grid.clear();
                if let Some(window) = &mut s.recent {
                    window.clear();
                }
                if let Some(j) = &mut s.journal {
                    j.clear().map_err(err)?;
                }
            }
            "interactive" => {
                if let Some(j) = &mut s.journal {
                    j.interactive(delta != 0).map_err(err)?;
                }
            }
            "timestamp" => {
                if let Some(j) = &mut s.journal {
                    j.timestamp(delta != 0)
                }
            }
            "rotate" => s
                .journal
                .as_mut()
                .ok_or("未启用串口日志")?
                .rotate()
                .map_err(err)?,
            "wrap" => s.grid.set_wrap(delta != 0),
            _ => return Err("未知终端操作".into()),
        }
        s.revision += 1;
        c.screen.changed.notify_all();
        Ok(())
    })
}

pub fn shutdown(state: &Sessions, id: Option<u32>) -> Result<()> {
    // 先从表中摘除，再等待线程排空，关闭一路不会阻塞其他连接。
    let connections = {
        let mut slot = state.lock().map_err(err)?;
        match id {
            Some(key) => vec![slot.active.remove(&key).ok_or("连接已失效")?],
            None => {
                slot.stopped = true;
                slot.active.drain().map(|(_, c)| c).collect()
            }
        }
    };
    let mut result = Ok(());
    for c in connections {
        if let Err(e) = finish(c) {
            result = Err(e)
        }
    }
    result
}
fn finish(c: Connection) -> Result<()> {
    // 先关闭发送端，等待读线程处理完队列并刷盘，再允许重新打开同一端口。
    c.screen.state.lock().map_err(err)?.revision += 1;
    c.screen.changed.notify_all();
    drop(c.sender);
    c.worker
        .join()
        .map_err(|_| "连接线程异常退出")?
        .map_err(err)?;
    if let Some(dir) = c.sample {
        if std::fs::read(dir.path().join("rx.log")).map_err(err)? != expected_recording().as_bytes()
        {
            return Err("录制数据不一致".into());
        }
    }
    Ok(())
}
// 与前端分别生成带批次号的期望数据，可发现整批丢失、重复和乱序。
fn expected_recording() -> String {
    (0..16)
        .map(|batch| format!("\x1b[32m串口🚀{batch}\x1b[0m\r\n").repeat(128))
        .collect()
}
#[tauri::command]
pub async fn session_close(state: State<'_, Sessions>, id: u32) -> Result<()> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = crate::upgrade::ACTIVITY
            .try_read()
            .map_err(|_| "正在安装升级")?;
        shutdown(&state, Some(id))
    })
    .await
    .map_err(err)?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn session_defaults_match_new_terminal_tier_and_allow_overrides() {
        assert_eq!(scrollback_preferences(None, None), (DEFAULT_HISTORY, 30));
        for tier in [-1, 0, 1000, 3000, 10000] {
            assert_eq!(scrollback_preferences(Some(tier), Some(50)), (tier, 50));
        }
    }

    #[test]
    fn existing_log_is_untouched() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("原始.log");
        new_log(&path).unwrap().write_all(b"original").unwrap();
        assert_eq!(
            new_log(&path).unwrap_err().kind(),
            io::ErrorKind::AlreadyExists
        );
        assert_eq!(std::fs::read(&path).unwrap(), b"original");
    }

    fn packet(data: Vec<u8>) -> Work {
        Work::Send(Packet {
            direct: false,
            data,
            text: None,
            done: tokio::sync::oneshot::channel().0,
        })
    }
    #[test]
    fn screen_frame_keeps_its_search_coordinates_after_a_resize() {
        let mut screen = Screen::default();
        screen.grid.resize(77, 17);
        screen.receive("第一行\r\n串口🚀15".as_bytes()).unwrap();
        screen.grid.find("串口🚀15", true, 0).unwrap();
        let old = screen.frame(0, None).unwrap();
        screen.grid.resize(82, 17);
        screen.grid.find("串口🚀15", true, 0).unwrap();
        screen.revision += 1;
        let new = screen.frame(old.revision, None).unwrap();
        assert_eq!(old.size, Some((77, 17)));
        assert_eq!(new.size, Some((82, 17)));
        assert_eq!(old.highlight, Some([77, 84]));
        assert_eq!(new.highlight, Some([82, 89]));
    }

    #[test]
    fn loopback_drains_binary_queue_and_skips_unchanged_frames() {
        let (sender, receiver) = mpsc::sync_channel(16);
        let screen = Display::default();
        let mut output = Vec::new();
        let bytes: Vec<_> = (0..=255u8).cycle().take(16384).collect();
        for _ in 0..16 {
            sender.try_send(packet(bytes.clone())).unwrap()
        }
        assert!(matches!(
            sender.try_send(packet(vec![1])),
            Err(mpsc::TrySendError::Full(_))
        ));
        drop(sender);
        run(None, receiver, &screen, &mut output).unwrap();
        assert_eq!(output, bytes.repeat(16));
        let s = screen.state.lock().unwrap();
        let f = s.frame(0, None).unwrap();
        assert_eq!(f.rx, 262144);
        assert_eq!(f.tx, f.rx);
        assert!(s.frame(f.revision, None).is_none());
    }

    #[test]
    fn redaction_applies_to_ack_journal_and_export_but_not_hex() {
        // 仅模拟成功的驱动回执。设备回显属于 RX，不能用回环来断言 TX 脱敏。
        let dir = tempfile::tempdir().unwrap();
        let files = SharedFiles::default();
        let options = serde_json::from_value(serde_json::json!({
            "enabled": true, "splitMb": 1, "flushMs": 10, "packetMs": 0,
            "timestamp": false, "txPrefix": "TX", "rxPrefix": "RX"
        }))
        .unwrap();
        let screen = Display::default();
        screen.state.lock().unwrap().journal =
            Some(Journal::new(options, files.clone(), dir.path(), "test").unwrap());
        let sent = |text: Option<&str>, data: &[u8]| {
            let (done, ack) = tokio::sync::oneshot::channel();
            confirm(
                Packet {
                    direct: false,
                    data: data.to_vec(),
                    text: text.map(str::to_owned),
                    done,
                },
                &screen,
            )
            .unwrap();
            ack.blocking_recv().unwrap()
        };
        assert!(!sent(Some("AT\r"), b"AT\r"));
        {
            let mut s = screen.state.lock().unwrap();
            s.receive(b"Pass").unwrap();
            s.receive(b"word:").unwrap();
        }
        assert!(sent(Some("test-input\r"), b"test-input\r"));
        assert!(!sent(None, &[0x1a, 0xff]));
        let mut state = screen.state.lock().unwrap();
        let frame = state.frame(0, Some(0)).unwrap();
        assert!(frame.lines.is_some());
        assert!(serde_json::to_value(frame).unwrap().get("size").is_none());
        let j = state.journal.as_mut().unwrap();
        j.finish().unwrap();
        let path = files.lock().unwrap().parts[0].clone();
        for content in [
            j.tail(32, 4096).0.join("\n"),
            std::fs::read_to_string(path).unwrap(),
        ] {
            assert!(content.contains("AT") && content.contains("***") && content.contains("1A FF"));
            assert!(!content.contains("test-input"));
        }
    }

    #[test]
    fn failed_transport_drops_pending_ack_and_queue() {
        // 本地关闭写半边可确定性地触发失败，不依赖远端复位的时间窗口。
        use std::net::{Shutdown, TcpListener, TcpStream};
        let server = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let client = TcpStream::connect(server.local_addr().unwrap()).unwrap();
        let _peer = server.accept().unwrap();
        client.shutdown(Shutdown::Write).unwrap();
        let (tx, rx) = mpsc::sync_channel(2);
        let (done, ack) = tokio::sync::oneshot::channel();
        tx.send(Work::Send(Packet {
            direct: false,
            data: vec![1],
            text: Some("early".into()),
            done,
        }))
        .unwrap();
        let screen = Display::default();
        assert!(run(Some(Transport::Tcp(client)), rx, &screen, &mut io::sink()).is_err());
        assert!(ack.blocking_recv().is_err());
        assert!(tx.try_send(packet(vec![2])).is_err());
        assert_eq!(screen.state.lock().unwrap().tx, 0);
    }

    #[test]
    fn rejected_update_does_not_stop_worker_or_write_bytes() {
        let (tx, rx) = mpsc::sync_channel(3);
        let (done, ack) = tokio::sync::oneshot::channel();
        tx.send(packet(vec![b'a'])).unwrap();
        tx.send(Work::Configure(Update::Baud(0), done)).unwrap();
        tx.send(packet(vec![b'b'])).unwrap();
        drop(tx);
        let mut out = Vec::new();
        run(None, rx, &Display::default(), &mut out).unwrap();
        assert!(ack.blocking_recv().unwrap().is_err());
        assert_eq!(out, b"ab");
    }
    #[test]
    fn log_error_stops_capture() {
        let (sender, receiver) = mpsc::sync_channel(1);
        sender.send(packet(vec![1, 2])).unwrap();
        drop(sender);
        let screen = Display::default();
        let mut full = &mut [0u8; 1][..];
        let e = run(None, receiver, &screen, &mut full).unwrap_err();
        assert_eq!(e.kind(), io::ErrorKind::WriteZero);
        assert_eq!(screen.state.lock().unwrap().rx, 0);
    }
}

// 后台标签不拉帧。单独查询异常，避免占用状态依赖页面是否可见。
#[tauri::command]
pub fn session_failures(state: State<'_, Sessions>) -> Result<Vec<(u32, String)>> {
    let registry = state.lock().map_err(err)?;
    Ok(registry
        .active
        .iter()
        .filter(|(_, c)| c.worker.is_finished())
        .map(|(&id, c)| {
            (
                id,
                c.screen
                    .state
                    .lock()
                    .ok()
                    .and_then(|s| s.error.clone())
                    .unwrap_or_else(|| "连接已断开".into()),
            )
        })
        .collect())
}
#[tauri::command]
pub fn forget_session(state: State<'_, Sessions>, id: u32) -> Result<()> {
    let mut registry = state.lock().map_err(err)?;
    if !registry.active.contains_key(&id) {
        registry.files.remove(&id);
    }
    Ok(())
}

#[tauri::command]
pub async fn open_journal(state: State<'_, Sessions>, id: u32, folder: bool) -> Result<()> {
    if is_smoke() || measure_idle() {
        return Err("测试不打开系统应用".into());
    }
    let files = state
        .lock()
        .map_err(err)?
        .files
        .get(&id)
        .cloned()
        .ok_or("会话已关闭")?;
    let path = files
        .lock()
        .map_err(err)?
        .parts
        .last()
        .cloned()
        .ok_or("未开启日志存储")?;
    let target = if folder {
        path.parent().ok_or("目录无效")?
    } else {
        path.as_path()
    }
    .to_path_buf();
    open_path(target).await
}

// 仅供已验证的日志文件及应用固定目录调用，前端不能传入任意文件或命令。
pub(crate) async fn open_path(target: std::path::PathBuf) -> Result<()> {
    #[cfg(target_os = "macos")]
    let program = "open";
    #[cfg(target_os = "windows")]
    let program = "explorer.exe";
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    let program = "xdg-open";
    tauri::async_runtime::spawn_blocking(move || {
        std::process::Command::new(program)
            .arg(target)
            .status()
            .map_err(err)
    })
    .await
    .map_err(err)??;
    Ok(())
}

// 已存在的文件先核对身份并拒绝替换任何会话的源文件。新目标用无覆盖提交，
// 防止检查后恰好有人在同一路径上开始录制。
fn publish_export(state: &Sessions, tmp: tempfile::NamedTempFile, path: &Path) -> Result<()> {
    tmp.as_file().sync_all().map_err(err)?;
    let registry = state.lock().map_err(err)?;
    if path.try_exists().map_err(err)? {
        for files in registry.files.values() {
            if files.lock().map_err(err)?.protects(path).map_err(err)? {
                return Err("另存为不能覆盖录制文件或会话日志，请选择其他文件".into());
            }
        }
        tmp.persist(path).map_err(err)?;
    } else {
        tmp.persist_noclobber(path).map_err(err)?;
    }
    Ok(())
}

#[tauri::command]
pub async fn save_terminal(
    app: AppHandle,
    state: State<'_, Sessions>,
    id: u32,
    snapshot: Option<bool>,
    hours: Option<u32>,
) -> Result<()> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let (files, screen) = {
            let registry = state.lock().map_err(err)?;
            (
                registry.files.get(&id).cloned().ok_or("会话已关闭")?,
                registry.active.get(&id).map(|c| c.screen.clone()),
            )
        };
        let full = !snapshot.unwrap_or(false) && !files.lock().map_err(err)?.parts.is_empty();
        let name = if full { "session.log" } else { "terminal.txt" };
        let path = if is_smoke() {
            crate::profiles::directory(&app)?.join(name)
        } else {
            let Some(file) = app.dialog().file().set_file_name(name).blocking_save_file() else {
                return Ok(());
            };
            file.into_path().map_err(err)?
        };
        let mut tmp =
            tempfile::NamedTempFile::new_in(path.parent().ok_or("保存目录无效")?).map_err(err)?;
        if full {
            let (parts, tail, skip) = {
                let mut guard = screen
                    .as_ref()
                    .map(|s| s.state.lock().map_err(err))
                    .transpose()?;
                let tail = match guard.as_mut().and_then(|view| view.journal.as_mut()) {
                    Some(j) => j.snapshot_tail().map_err(err)?,
                    None => String::new(),
                };
                let files = files.lock().map_err(err)?;
                let parts = files
                    .parts
                    .iter()
                    .map(|p| Ok((p.clone(), p.metadata()?.len())))
                    .collect::<io::Result<Vec<_>>>()
                    .map_err(err)?;
                (
                    parts,
                    tail,
                    files.skip(hours.unwrap_or(0), chrono::Utc::now().timestamp()),
                )
            };
            journal::export(&parts, &mut tmp, skip).map_err(err)?;
            tmp.write_all(tail.as_bytes()).map_err(err)?;
        } else {
            let screen = screen.ok_or("终端已断开，无法取得屏幕快照")?;
            let text = screen.state.lock().map_err(err)?.grid.text(-1, -1);
            tmp.write_all(text.as_bytes()).map_err(err)?;
        }
        publish_export(&state, tmp, &path)
    })
    .await
    .map_err(err)?
}

#[test]
fn snapshot_never_replaces_another_live_recording() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("raw.log");
    let mut raw = new_log(&path).unwrap();
    raw.write_all(b"before").unwrap();
    let state = Sessions::default();
    let files = SharedFiles::default();
    files.lock().unwrap().raw = Some(path.clone());
    state.lock().unwrap().files.insert(7, files);
    let tmp = tempfile::NamedTempFile::new_in(dir.path()).unwrap();
    assert!(publish_export(&state, tmp, &path).is_err());
    raw.write_all(b"after").unwrap();
    assert_eq!(std::fs::read(path).unwrap(), b"beforeafter");
}

// 系统标题栏和快捷键共用关窗确认。只有用户确认后才断开，并在销毁窗口前报告刷盘失败。
pub fn request_close(window: &tauri::Window) -> bool {
    use tauri::Manager;
    use tauri_plugin_dialog::MessageDialogButtons;
    static ASKING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
    let sessions = window.state::<Sessions>().inner().clone();
    let active = sessions.lock().is_ok_and(|s| !s.active.is_empty());
    let ftp = window.state::<crate::ftp::Client>();
    let transferring = ftp.try_lock().map_or(true, |f| f.is_some());
    if !active
        && !transferring
        && !crate::ftp_server::active(window.state::<crate::ftp_server::Host>().inner())
    {
        return false;
    }
    if ASKING.swap(true, Ordering::SeqCst) {
        return true;
    }
    let w = window.clone();
    let close = move |confirmed: bool| {
        if !confirmed {
            ASKING.store(false, Ordering::SeqCst);
            return;
        }
        tauri::async_runtime::spawn_blocking(move || {
            if let Err(error) = shutdown(&sessions, None) {
                w.dialog()
                    .message(format!("关闭连接或写入日志失败：{error}"))
                    .show(move |_| {
                        let _ = w.destroy();
                    });
            } else {
                let _ = w.destroy();
            }
        });
    };
    if crate::settings::CONFIRM_CLOSE.load(Ordering::Relaxed) {
        window
            .dialog()
            .message("仍有活动连接或文件传输，退出将断开连接。确定退出？")
            .buttons(MessageDialogButtons::OkCancel)
            .show(close);
    } else {
        close(true)
    }
    true
}
