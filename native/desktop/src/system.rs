//! 系统功能只在用户主动开启时占用资源。创建托盘失败时保留正常最小化路径。
use crate::err;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Mutex,
};
use tauri::{
    menu::{Menu, MenuItem},
    tray::TrayIconBuilder,
    AppHandle, Manager,
};
static TRAY: AtomicBool = AtomicBool::new(false);
static AWAKE: Mutex<Option<Inhibitor>> = Mutex::new(None);
// 菜单的“退出”跳过隐藏分支，但仍复用活动连接确认和日志收尾。
pub fn exit(window: &tauri::WebviewWindow) -> Result<(), String> {
    if !crate::sessions::request_close(&window.as_ref().window()) {
        window.destroy().map_err(err)?;
    }
    Ok(())
}
pub fn tray_enabled() -> bool {
    TRAY.load(Ordering::Relaxed)
}

#[cfg(unix)]
struct Inhibitor(std::process::Child);
#[cfg(unix)]
impl Inhibitor {
    fn start() -> Result<Self, String> {
        use std::process::Command;
        #[cfg(not(target_os = "macos"))]
        use std::process::Stdio;
        #[cfg(target_os = "macos")]
        let mut child = Command::new("/usr/bin/caffeinate")
            .args(["-di", "-w", &std::process::id().to_string()])
            .spawn()
            .map_err(err)?;
        #[cfg(not(target_os = "macos"))]
        let mut child = Command::new("systemd-inhibit")
            .args([
                "--what=idle:sleep",
                "--who=SuperConnectX",
                "--why=Active desktop session",
                "cat",
            ])
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .spawn()
            .map_err(err)?;

        std::thread::sleep(std::time::Duration::from_millis(100));
        if child.try_wait().map_err(err)?.is_some() {
            return Err("系统拒绝阻止休眠".into());
        }
        Ok(Self(child))
    }
}
#[cfg(unix)]
impl Drop for Inhibitor {
    fn drop(&mut self) {
        self.0.stdin.take();
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}
#[cfg(windows)]
struct Inhibitor {
    _stop: std::sync::mpsc::Sender<()>,
}
#[cfg(windows)]
impl Inhibitor {
    fn start() -> Result<Self, String> {
        use windows_sys::Win32::System::Power::{
            SetThreadExecutionState, ES_CONTINUOUS, ES_DISPLAY_REQUIRED, ES_SYSTEM_REQUIRED,
        };
        let (stop, wait) = std::sync::mpsc::channel();
        let (tx, rx) = std::sync::mpsc::channel();
        // Windows 唤醒锁属于调用线程，注册与撤销必须在同一线程。
        std::thread::spawn(move || {
            let ok = unsafe {
                SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED | ES_DISPLAY_REQUIRED)
            } != 0;
            let _ = tx.send(ok);
            if ok {
                let _ = wait.recv();
                unsafe {
                    SetThreadExecutionState(ES_CONTINUOUS);
                }
            }
        });
        if !rx.recv().map_err(err)? {
            return Err("系统拒绝阻止休眠".into());
        }
        Ok(Self { _stop: stop })
    }
}
pub fn release() {
    if let Ok(mut active) = AWAKE.lock() {
        active.take();
    }
}
pub fn apply(app: &AppHandle, tray: bool, awake: bool) -> Result<(), String> {
    if crate::is_smoke() || crate::measure_idle() {
        return Ok(());
    }
    if tray && !tray_enabled() {
        let show = MenuItem::with_id(app, "restore-window", "显示主窗口", true, None::<&str>)
            .map_err(err)?;
        let exit_item =
            MenuItem::with_id(app, "exit-window", "退出", true, None::<&str>).map_err(err)?;
        let menu = Menu::with_items(app, &[&show, &exit_item]).map_err(err)?;
        TrayIconBuilder::with_id("scx-tray")
            .icon(app.default_window_icon().ok_or("缺少托盘图标")?.clone())
            .tooltip("SuperConnectX")
            .menu(&menu)
            .show_menu_on_left_click(true)
            .on_menu_event(|app, event| {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.unminimize();
                    let _ = window.show();
                    let _ = window.set_focus();
                    if event.id.as_ref() == "exit-window" {
                        let _ = exit(&window);
                    }
                }
            })
            .build(app)
            .map_err(err)?;
        TRAY.store(true, Ordering::Relaxed);
    } else if !tray && TRAY.swap(false, Ordering::Relaxed) {
        app.remove_tray_by_id("scx-tray");
    }
    let mut active = AWAKE.lock().map_err(err)?;
    if awake && active.is_none() {
        *active = Some(Inhibitor::start()?);
    }
    if !awake {
        active.take();
    }
    Ok(())
}
