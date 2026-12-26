#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
//! SuperConnectX 桌面入口。只处理系统选择器返回的文件或自建样本，前端不传文件路径。
#[cfg(any(windows, target_os = "macos", test))]
mod cli_path;
mod commands;
mod config_zip;
mod credentials;
mod desktop_ui;
mod ftp;
mod ftp_access;
mod ftp_server;
mod journal;
mod lab;
mod legacy_import;
#[cfg(any(target_os = "linux", test))]
mod linux_serial;
mod maintenance;
mod migration;
mod profiles;
mod redaction;
mod releases;
mod startup;
mod system;
mod terminal_log;
mod virtual_ports;
mod window_state;
use scx_core::serial;
mod sessions;
mod settings;
mod ssh;
mod syntax;
mod transport;
mod upgrade;
use scx_log_engine as logs;
use serde::Serialize;
use std::{
    fs::File,
    io::{BufWriter, Write},
    path::PathBuf,
    sync::{Arc, Mutex},
    time::Instant,
};
use tauri::{AppHandle, Manager, State};
use tauri_plugin_dialog::DialogExt;
use tempfile::TempDir;

const PAGE: usize = 100;
type Session = Arc<Mutex<Option<Log>>>;

struct Log {
    source: PathBuf,
    // 索引和模拟数据都随当前会话释放，不在源文件旁写入内容。
    cache: TempDir,
}

#[derive(Serialize)]
struct Summary {
    name: String,
    bytes: u64,
    lines: u64,
    millis: u128,
}

#[derive(Serialize)]
struct Hit {
    line: u64,
    offset: u64,
    before: String,
    after: String,
}

#[derive(Serialize)]
struct Results {
    hits: Vec<Hit>,
    next: Option<u64>,
    micros: u128,
}

fn sample(cache: &TempDir) -> std::io::Result<PathBuf> {
    let path = cache.path().join("串口回放.log");
    let mut out = BufWriter::new(File::create(&path)?);
    for i in 0..100_000 {
        let status = if i % 512 == 0 {
            "ERROR 接收超时"
        } else {
            "INFO 设备正常"
        };
        writeln!(
            out,
            "[{:02}:{:02}:{:02}.{:03}] COM{} RX  {}  seq={i}",
            i / 3600000,
            i / 60000 % 60,
            i / 1000 % 60,
            i % 1000,
            i % 7 + 1,
            status
        )?;
    }
    out.flush()?;
    Ok(path)
}

fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

fn is_smoke() -> bool {
    std::env::args_os().any(|s| s == "--smoke")
}

fn measure_idle() -> bool {
    std::env::args_os().any(|s| s == "--measure-idle")
}

// Linux 未映射的 GTK 窗口可能只有 1×1 视口。只有脚本明确指定本次 Xvfb 显示器
// 且进程处于回归模式时才显示窗口。本机默认回归和资源采样仍在后台进行。
fn mapped_smoke() -> bool {
    cfg!(target_os = "linux")
        && is_smoke()
        && !measure_idle()
        && virtual_display(
            std::env::var("DISPLAY").ok().as_deref(),
            std::env::var("SCX_LAB_DISPLAY").ok().as_deref(),
        )
}

fn virtual_display(display: Option<&str>, expected: Option<&str>) -> bool {
    display == expected
        && display
            .and_then(|s| s.strip_prefix(':'))
            .is_some_and(|id| !id.is_empty() && id.bytes().all(|b| b.is_ascii_digit()))
}

#[test]
fn only_explicit_matching_virtual_display_can_show_smoke() {
    assert!(virtual_display(Some(":99"), Some(":99")));
    assert!(!virtual_display(None, None));
    assert!(!virtual_display(Some(":0"), None));
    assert!(!virtual_display(Some(":0"), Some(":99")));
    assert!(!virtual_display(Some(""), Some("")));
    assert!(!virtual_display(Some("host:0"), Some("host:0")));
}

// 只在隐藏测量进程分配网格，不启动串口与网络。
fn measure_grids() -> Vec<scx_terminal_core::EmbeddedTerminal> {
    let mut grids = Vec::new();
    if std::env::var("SCX_HISTORY").as_deref() == Ok("8") {
        let limit = if std::env::var("SCX_HISTORY_LIMIT").as_deref() == Ok("1000") {
            1000
        } else {
            10000
        };
        let batch = "日志 🚀 connected host=localhost bytes=1024\r\n".repeat(100);
        for _ in 0..8 {
            let mut grid = scx_terminal_core::EmbeddedTerminal::with_history(limit);
            grid.resize(100, 30);
            for _ in 0..110 {
                grid.write(batch.as_bytes());
            }
            grid.scroll(10000);
            assert_eq!(grid.render_frame().offset, limit);
            grids.push(grid)
        }
    }
    grids
}
// 仅在 Vue 挂载且指定负载准备完成后通知采样器。
#[tauri::command]
fn boot(app: AppHandle, window: tauri::WebviewWindow) -> &'static str {
    if (is_smoke() || measure_idle()) && !mapped_smoke() && window.is_visible().unwrap_or(true) {
        app.exit(1);
        return "idle";
    }
    if measure_idle() {
        std::thread::spawn(move || {
            let grids = measure_grids();
            println!("SCX_IDLE");
            std::thread::sleep(std::time::Duration::from_millis(2500));
            drop(grids);
            app.exit(0);
        });
        return "idle";
    }
    if is_smoke() {
        "smoke"
    } else {
        "desktop"
    }
}

#[tauri::command]
async fn open_log(
    app: AppHandle,
    state: State<'_, Session>,
    demo: bool,
) -> Result<Option<Summary>, String> {
    let session = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let mut current = session.try_lock().map_err(|_| "任务进行中")?;
        let cache = tempfile::tempdir().map_err(err)?;
        let source = if demo {
            sample(&cache).map_err(err)?
        } else {
            if is_smoke() || measure_idle() {
                return Err("自动测试禁止打开文件选择器".into());
            }
            let Some(file) = app.dialog().file().blocking_pick_file() else {
                return Ok(None);
            };
            file.into_path().map_err(err)?
        };
        if !source.is_file() {
            return Err("请选择普通文件".into());
        }
        let start = Instant::now();
        let stats = logs::build(&source, &cache.path().join("index")).map_err(err)?;
        let name = source
            .file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .into_owned();
        // 仅在新索引成功后替换旧会话，取消选择和失败不丢失原结果。
        *current = Some(Log { source, cache });
        Ok(Some(Summary {
            name,
            bytes: stats.bytes,
            lines: stats.lines,
            millis: start.elapsed().as_millis(),
        }))
    })
    .await
    .map_err(err)?
}

fn query_log(log: &Log, query: &str, from: u64) -> Result<Results, String> {
    if query.len() > 512 || query.is_empty() || query.contains(['\r', '\n']) || from == 0 {
        return Err("请输入 1 至 512 字节的单行关键词".into());
    }
    let start = Instant::now();
    let mut hits = Vec::with_capacity(PAGE);
    let mut next = None;
    logs::search(
        &log.source,
        query,
        Some(&log.cache.path().join("index")),
        from,
        PAGE as u64 + 1,
        |line, offset, bytes, pos| {
            if hits.len() == PAGE {
                next = Some(line);
                return Ok(());
            }
            // 按命中位置截断长行，最多传输 100 个片段，不把整个日志或 8 MiB 长行转给 WebView。
            let mut left = pos.saturating_sub(128);
            let end = pos + query.len();
            let mut right = bytes.len().min(end + 256);
            while left < pos && bytes[left] & 0xc0 == 0x80 {
                left += 1;
            }
            while right > end && right < bytes.len() && bytes[right] & 0xc0 == 0x80 {
                right -= 1;
            }
            let mut before = String::from_utf8_lossy(&bytes[left..pos]).into_owned();
            let mut after = String::from_utf8_lossy(&bytes[end..right]).into_owned();
            if left > 0 {
                before.insert(0, '…');
            }
            if right < bytes.len() {
                after.push('…');
            }
            hits.push(Hit {
                line,
                offset,
                before,
                after,
            });
            Ok(())
        },
    )
    .map_err(err)?;
    Ok(Results {
        hits,
        next,
        micros: start.elapsed().as_micros(),
    })
}

#[tauri::command]
async fn search_log(
    state: State<'_, Session>,
    query: String,
    from: u64,
) -> Result<Results, String> {
    let session = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let current = session.try_lock().map_err(|_| "任务进行中")?;
        query_log(current.as_ref().ok_or("请先打开日志")?, &query, from)
    })
    .await
    .map_err(err)?
}

#[tauri::command]
fn restoring() -> bool {
    is_smoke() && std::env::args_os().any(|s| s == "--restore")
}
#[tauri::command]
fn smoke_pin() -> Result<String, String> {
    if !is_smoke() {
        return Err("仅供回归测试".into());
    }
    std::env::var("SCX_LAB_PIN").map_err(err)
}
// 只暴露当前隐藏测试的临时端口，不读取前端指定的环境变量。
#[tauri::command]
fn smoke_ports() -> Result<std::collections::HashMap<String, u16>, String> {
    if !is_smoke() {
        return Err("仅供回归测试".into());
    }
    ["TCP", "UDP", "TELNET", "SSH", "FTP"]
        .into_iter()
        .map(|kind| {
            let port = std::env::var(format!("SCX_LAB_{kind}"))
                .map_err(err)?
                .parse()
                .map_err(err)?;
            Ok((kind.to_lowercase(), port))
        })
        .collect()
}

// 仅用于隐藏窗口与 CLI 子进程同步。通过固定文件名通知父进程，不接受可执行路径或命令内容。
#[tauri::command]
async fn smoke_cli(app: AppHandle, opened: bool) -> Result<(), String> {
    if !is_smoke() {
        return Err("仅供隐藏窗口回归".into());
    }
    if std::env::var_os("SCX_LAB_CLI").is_none() {
        return Ok(());
    }
    let phase = if opened { "opened" } else { "closed" };
    let dir = profiles::directory(&app)?;
    std::fs::write(dir.join(format!("cli-{phase}")), b"ready").map_err(err)?;
    let ack = dir.join(format!("cli-{phase}.ok"));
    let timeout = std::time::Instant::now() + std::time::Duration::from_secs(10);
    while !ack.try_exists().map_err(err)? {
        if std::time::Instant::now() >= timeout {
            return Err(format!("未收到 CLI 回执 {phase}"));
        }
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }
    Ok(())
}

// 隐藏回归只报告计数和耗时。文件路径固定在本轮临时目录，禁止写入真实配置。
#[tauri::command]
async fn journal_replay(
    app: AppHandle,
    rows: u32,
    batch_size: u32,
    mounted: u32,
    millis: u32,
) -> Result<(), String> {
    if !is_smoke() {
        return Err("仅供隐藏窗口回归".into());
    }
    let summary = serde_json::json!({"rows":rows, "batchSize":batch_size, "mounted":mounted, "millis":millis});
    profiles::save(
        &profiles::directory(&app)?.join("journal-replay.json"),
        &summary,
    )?;
    Ok(())
}

#[tauri::command]
fn finish_smoke(app: AppHandle, state: State<'_, Session>, ok: bool, detail: String) {
    if is_smoke() {
        if let Ok(mut log) = state.lock() {
            *log = None;
        }
        if !ok {
            // Windows GUI 进程未必有 stderr。失败原因交给父进程读取，避免被子进程退出错误覆盖。
            if let Ok(dir) = profiles::directory(&app) {
                let _ = profiles::save(&dir.join("smoke-failure.json"), &detail);
            }
            eprintln!("隐藏窗口回归失败：{detail}");
        }
        app.exit(if ok { 0 } else { 1 });
    }
}

// 离线预览复用实际发送的编码器。只返回长度或编码错误，不访问会话、日志或设备。
#[tauri::command]
fn encoded_length(encoding: String, text: String) -> Result<usize, String> {
    if text.len() > 65536 {
        return Err("每次最多发送 16 KiB".into());
    }
    let codec = serial::Codec::new(&serial::Params {
        encoding,
        ..Default::default()
    })?;
    Ok(codec.encode(&text)?.len())
}

fn main() {
    // 安装器只维护当前用户的 PATH，处理完即退出，不初始化 WebView 或设备。
    #[cfg(windows)]
    if let Some(code) = cli_path::installer_action() {
        std::process::exit(code);
    }
    let mut context = tauri::generate_context!();
    startup::options().configure(context.config_mut());
    // 隐藏测试在慢速机器上可能跨过 WebKit 的后台挂起时间。仅回归进程禁用节流。
    if is_smoke() {
        for window in &mut context.config_mut().app.windows {
            window.background_throttling =
                Some(tauri::utils::config::BackgroundThrottlingPolicy::Disabled);
        }
    }
    let builder = tauri::Builder::default();
    #[cfg(target_os = "macos")]
    let builder = builder.activate_ignoring_other_apps(false);
    builder
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(upgrade::Upgrade::default())
        .manage(ftp::Client::default())
        .manage(ftp_server::Host::default())
        .manage(Session::default())
        .manage(sessions::Sessions::default())
        .manage(lab::MockHost::default())
        .invoke_handler(tauri::generate_handler![
            sessions::serial_ports,
            sessions::save_terminal,
            sessions::session_events,
            sessions::forget_session,
            sessions::open_journal,
            desktop_ui::legacy_preferences,
            desktop_ui::legacy_serial_tabs,
            desktop_ui::resources,
            desktop_ui::fullscreen,
            desktop_ui::desktop_action,
            sessions::session_open,
            sessions::session_send,
            lab::lab_tool,
            sessions::lab_feed,
            sessions::lab_step,
            encoded_length,
            sessions::session_serial,
            sessions::session_recent,
            sessions::session_tail,
            sessions::session_frame,
            sessions::session_find,
            sessions::session_view,
            sessions::session_close,
            ftp::ftp_request,
            ftp_server::ftp_server,
            virtual_ports::virtual_ports,
            profiles::profiles,
            settings::desktop_settings,
            maintenance::maintenance,
            settings::serial_preferences,
            syntax::syntax_matches,
            releases::check_release,
            upgrade::download_upgrade,
            upgrade::install_upgrade,
            upgrade::cancel_upgrade,
            releases::open_project_link,
            commands::command_book,
            restoring,
            smoke_pin,
            ssh::ssh_fingerprint,
            smoke_ports,
            smoke_cli,
            boot,
            open_log,
            search_log,
            journal_replay,
            finish_smoke
        ])
        .on_window_event(|window, event| {
            // 独立窗口只显示已有会话。关闭它不能触发主窗口的托盘、日志清理和全局断线。
            if window.label() != "main" {
                return;
            }
            // 移动和缩放连续触发，只更新待写状态并由后台线程限频落盘；关闭和销毁同步写最后状态。
            match event {
                tauri::WindowEvent::Moved(_) | tauri::WindowEvent::Resized(_) => {
                    window_state::remember(window.app_handle());
                }
                tauri::WindowEvent::CloseRequested { .. } | tauri::WindowEvent::Destroyed => {
                    window_state::flush(window.app_handle());
                }
                _ => {}
            }
            if matches!(
                event,
                tauri::WindowEvent::Resized(_) | tauri::WindowEvent::Focused(false)
            ) && system::tray_enabled()
                && window.is_minimized().unwrap_or(false)
            {
                let _ = window.hide();
            }
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                if (system::tray_enabled() && window.hide().is_ok())
                    || (!is_smoke() && !measure_idle() && sessions::request_close(window))
                {
                    api.prevent_close();
                }
            }
            // 关闭时显式移除临时索引，不依赖进程退出时的全局析构顺序。
            if matches!(event, tauri::WindowEvent::Destroyed) {
                for (label, view) in window.app_handle().webview_windows() {
                    if label.starts_with("terminal-") {
                        let _ = view.destroy();
                    }
                }
                system::release();
                if let Err(e) = sessions::shutdown(&window.state::<sessions::Sessions>(), None) {
                    eprintln!("{e}");
                }
                let session = window.state::<Session>();
                if let Ok(mut log) = session.try_lock() {
                    *log = None;
                };
            }
        })
        .setup(|app| {
            if is_smoke() || measure_idle() {
                #[cfg(target_os = "macos")]
                app.set_activation_policy(tauri::ActivationPolicy::Accessory);
                if mapped_smoke() {
                    app.get_webview_window("main").unwrap().show()?;
                }
            } else {
                let window = app.get_webview_window("main").unwrap();
                window_state::restore(app.handle());
                window.show()?;
                #[cfg(target_os = "macos")]
                if let Ok(home) = app.path().home_dir() {
                    tauri::async_runtime::spawn_blocking(move || cli_path::register_mac(&home));
                }
            }
            Ok(())
        })
        .build(context)
        .expect("SuperConnectX 无法启动")
        .run(|app, event| {
            if matches!(
                event,
                tauri::RunEvent::ExitRequested { .. } | tauri::RunEvent::Exit
            ) {
                window_state::flush(app);
            }
        });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preview_uses_serial_codec_and_never_opens_a_session() {
        assert_eq!(encoded_length("gbk".into(), "中\r\n".into()).unwrap(), 4);
        assert_eq!(encoded_length("utf16be".into(), "😀".into()).unwrap(), 4);
        assert!(encoded_length("ascii".into(), "中".into()).is_err());
        assert!(encoded_length("unknown".into(), "x".into()).is_err());
        assert!(encoded_length("gbk".into(), "a".repeat(65537)).is_err());
    }

    fn indexed(bytes: &[u8]) -> Log {
        let cache = tempfile::tempdir().unwrap();
        let source = cache.path().join("设备.log");
        std::fs::write(&source, bytes).unwrap();
        logs::build(&source, &cache.path().join("index")).unwrap();
        Log { source, cache }
    }

    #[test]
    fn page_and_unicode_context() {
        let text = format!("{}目标{}", "设备".repeat(1000), "🚀".repeat(500));
        let log = indexed(text.as_bytes());
        let page = query_log(&log, "目标", 1).unwrap();
        let hit = &page.hits[0];
        assert!(hit.before.starts_with('…') && hit.after.ends_with('…'));
        assert!(!hit.before.contains('�') && !hit.after.contains('�'));
        assert!(hit.before.len() <= 131 && hit.after.len() <= 259);
        assert!(page.next.is_none());
        assert!(query_log(&log, "x", 0).is_err());
        assert!(query_log(&log, &"x".repeat(513), 1).is_err());
        assert!(query_log(&log, "x\ny", 1).is_err());
    }

    #[test]
    fn pagination_has_no_gaps_or_duplicates() {
        let log = indexed("a\r\n命中\n".repeat(201).as_bytes());
        let mut rows = Vec::new();
        let mut from = 1;
        loop {
            let page = query_log(&log, "命中", from).unwrap();
            assert!(page.hits.len() <= PAGE);
            rows.extend(page.hits.into_iter().map(|hit| hit.line));
            let Some(next) = page.next else { break };
            assert!(next > from);
            from = next;
        }
        assert_eq!(rows, (1..=201).map(|i| i * 2).collect::<Vec<_>>());
    }
}
