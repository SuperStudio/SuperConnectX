//! 复用旧版状态栏的整机指标，仅读取已有快捷键、布局和串口显示参数。
use crate::{err, is_smoke, measure_idle};
use serde_json::{json, Value};
use std::{
    path::Path,
    sync::{LazyLock, Mutex},
};
use tauri::Manager;
// macOS 的 WebKit 辅助进程由系统托管，不能只查父 PID。仅汇总同一资源组里的 WebKit。
#[cfg(target_os = "macos")]
fn sample_processes(
    sys: &mut sysinfo::System,
    root: sysinfo::Pid,
    kind: sysinfo::ProcessRefreshKind,
) -> Vec<sysinfo::Pid> {
    fn coalition(pid: i32) -> Option<u64> {
        let mut ids = [0u64; 2];
        // 按 XNU proc_pidcoalitioninfo 的返回长度检查，接口不可用时只报告主进程。
        let size = std::mem::size_of_val(&ids) as i32;
        let n = unsafe { libc::proc_pidinfo(pid, 20, 0, ids.as_mut_ptr().cast(), size) };
        (n == size && ids[0] != 0).then_some(ids[0])
    }
    let mut members = vec![root];
    if let Some(group) = coalition(root.as_u32() as i32) {
        let mut ids = vec![0i32; 4096];
        // 只读进程编号和所属组，不采集其他应用的命令行、文件或环境变量。
        let n = unsafe { libc::proc_listallpids(ids.as_mut_ptr().cast(), (ids.len() * 4) as i32) };
        for pid in ids.into_iter().take(n.max(0) as usize) {
            if pid <= 0 || pid as u32 == root.as_u32() || coalition(pid) != Some(group) {
                continue;
            }
            let mut name = [0u8; 256];
            let len = unsafe { libc::proc_name(pid, name.as_mut_ptr().cast(), name.len() as u32) };
            if len > 0 && name.starts_with(b"com.apple.WebKit") {
                members.push(sysinfo::Pid::from_u32(pid as u32))
            }
        }
    }
    sys.refresh_processes_specifics(sysinfo::ProcessesToUpdate::Some(&members), true, kind);
    members
}
#[cfg(not(target_os = "macos"))]
fn sample_processes(
    sys: &mut sysinfo::System,
    root: sysinfo::Pid,
    kind: sysinfo::ProcessRefreshKind,
) -> Vec<sysinfo::Pid> {
    sys.refresh_processes_specifics(sysinfo::ProcessesToUpdate::All, true, kind.without_tasks());
    let mut members = vec![root];
    let mut index = 0;
    while let Some(&parent) = members.get(index) {
        for (&id, p) in sys.processes() {
            if p.parent() == Some(parent) && !members.contains(&id) {
                members.push(id)
            }
        }
        index += 1;
    }
    members
}
#[tauri::command]
pub async fn resources() -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(||{
        static SAMPLER: LazyLock<Mutex<sysinfo::System>> = LazyLock::new(Default::default);
        let mut sys=SAMPLER.lock().map_err(err)?;
        sys.refresh_cpu_usage();
        sys.refresh_memory_specifics(sysinfo::MemoryRefreshKind::nothing().with_ram());
        let root=sysinfo::Pid::from_u32(std::process::id());
        let ids=sample_processes(&mut sys,root,sysinfo::ProcessRefreshKind::nothing().with_cpu().with_memory());
        let mut cpu=0.0;
        let mut rss=0u64;
        for pid in &ids {
            if let Some(p)=sys.process(*pid){ cpu+=p.cpu_usage(); rss=rss.saturating_add(p.memory()); }
        }
        let total=sys.total_memory();
        let used=sys.used_memory().min(total);
        // 进程 CPU 按逻辑核心数折算到整机口径。共享页会重复计入 RSS，因此差值仅作估算。
        let app=(cpu/sys.cpus().len().max(1) as f32).clamp(0.,100.);
        Ok(json!({"cpu":sys.global_cpu_usage().clamp(0.,100.),"memRate":100.0*used as f64/total.max(1) as f64,
            "appCpu":app,"appBytes":rss,"usedBytes":used,"totalBytes":total,"processes":ids.len()}))
    }).await.map_err(err)?
}
#[tauri::command]
pub fn fullscreen(window: tauri::WebviewWindow) -> Result<(), String> {
    if is_smoke() || measure_idle() {
        return Ok(());
    }
    window
        .set_fullscreen(!window.is_fullscreen().map_err(err)?)
        .map_err(err)
}
pub(crate) fn read(dir: &Path, file: &str) -> Option<Value> {
    let path = dir.join(file);
    let meta = path.symlink_metadata().ok()?;
    if !meta.is_file() || meta.len() > 4 * 1024 * 1024 {
        return None;
    }
    serde_json::from_slice(&std::fs::read(path).ok()?).ok()
}
fn preferences(dir: &Path) -> Value {
    let bindings = read(dir, "shortcuts.json").unwrap_or_default();
    let sidebar = read(dir, "app-settings.json").unwrap_or_default();
    let mut ports = read(dir, "com-settings.json").unwrap_or_default();
    // 严格限定字段，避免读取命令输入草稿、历史或身份验证信息到工作区。
    if let Some(rows) = ports.get_mut("ports").and_then(Value::as_object_mut) {
        for row in rows.values_mut() {
            if let Some(obj) = row.as_object_mut() {
                obj.retain(|k, _| {
                    matches!(
                        k.as_str(),
                        "baudRate"
                            | "fontSize"
                            | "fontFamily"
                            | "readTimeout"
                            | "writeTimeout"
                            | "dtr"
                            | "rts"
                            | "packetTimeout"
                            | "showTimestamp"
                            | "dataBits"
                            | "stopBits"
                            | "parity"
                            | "flowControl"
                            | "encoding"
                            | "hexDisplayMode"
                            | "autoNewline"
                            | "lineEnding"
                            | "hexMode"
                            | "remark"
                            | "crcEnabled"
                            | "crcMethod"
                    )
                });
            }
        }
    }
    json!({"shortcuts":bindings["shortcuts"], "sidebar":sidebar["sidebar"], "ports":ports["ports"],
        "display": {"wrap": sidebar["terminalWordWrap"].as_bool(),
                    "numbered": sidebar["terminalLineNumbers"].as_bool()}})
}

// 旧版会话对象可能混有密码、历史命令、连接状态和脚本。只传出离线重建串口所需的字段。
fn offline_tabs(data: &Value) -> Vec<Value> {
    let session = &data["session"];
    let pinned = session["pinnedTabIds"].as_array();
    let Some(tabs) = session["tabs"].as_array() else {
        return vec![];
    };
    tabs.iter()
        .filter(|t| t["connectionType"] == "com")
        .filter_map(|t| {
            let name = t["comName"].as_str()?.trim();
            if name.is_empty() || name.len() > 256 || name.chars().any(char::is_control) {
                return None;
            }
            let baud = t["baudRate"]
                .as_u64()
                .filter(|n| (1..=u32::MAX as u64).contains(n));
            let id = t.get("id").filter(|id| id.is_string() || id.is_number());
            Some(json!({
                "name": name,
                "baud": baud,
                "fixed": id.is_some_and(|id| pinned.is_some_and(|p| p.contains(id))),
                "selected": id.is_some_and(|id| id == &session["activeTabId"])
            }))
        })
        .collect()
}

#[tauri::command]
pub async fn legacy_serial_tabs(app: tauri::AppHandle) -> Result<Vec<Value>, String> {
    let dir = legacy_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        read(&dir, "app-settings.json")
            .map(|s| offline_tabs(&s))
            .ok_or_else(|| "未找到可读取的旧版工作区".to_owned())
    })
    .await
    .map_err(err)?
}
#[tauri::command]
pub async fn legacy_preferences(app: tauri::AppHandle) -> Result<Value, String> {
    if is_smoke() || measure_idle() {
        return Ok(json!({}));
    }
    let dir = legacy_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || preferences(&dir))
        .await
        .map_err(err)
}

pub(crate) fn legacy_dir(app: &tauri::AppHandle) -> Result<std::path::PathBuf, String> {
    // 测试仅允许读取临时样本，禁止回退到开发者的真实配置。
    if is_smoke() || measure_idle() {
        return Ok(crate::profiles::directory(app)?.join("userdata"));
    }
    if let Some(dir) = &crate::startup::options().dir {
        return Ok(dir.join("userdata"));
    }
    // Electron 在 Linux 上使用 XDG_CONFIG_HOME，其他两端使用应用数据目录。
    #[cfg(target_os = "linux")]
    let base = app.path().config_dir();
    #[cfg(not(target_os = "linux"))]
    let base = app.path().data_dir();
    Ok(base.map_err(err)?.join("superconnectx/userdata"))
}
#[test]
fn legacy_filters_input() {
    let dir = tempfile::tempdir().unwrap();
    assert!(preferences(dir.path())["ports"].is_null());
    std::fs::write(
        dir.path().join("com-settings.json"),
        br#"{"ports":{"COM1":{"baudRate":9600,"commandInput":"private"}}}"#,
    )
    .unwrap();
    let p = preferences(dir.path());
    assert_eq!(p["ports"]["COM1"]["baudRate"], 9600);
    assert!(!p.to_string().contains("private"))
}

#[test]
fn offline_serial_tabs_are_an_allow_list() {
    let data = json!({"session":{"tabs":[
        {"id":"a","connectionType":"com","comName":"COM12","baudRate":115200,"wasConnected":true,
         "password":"secret","commandInput":"secret","sessionId":"secret"},
        {"connectionType":"ssh","comName":"secret"},
        {"connectionType":"com","comName":"  "},
        {"connectionType":"com","comName":"COM3","baudRate":-1}
    ],"activeTabId":"a","pinnedTabIds":["a"]}});
    let tabs = offline_tabs(&data);
    assert_eq!(
        tabs,
        vec![
            json!({"name":"COM12","baud":115200,"selected":true,"fixed":true}),
            json!({"name":"COM3","baud":null,"selected":false,"fixed":false})
        ]
    );
    assert!(offline_tabs(&Value::Null).is_empty());
}

// 菜单退出和系统关闭走相同的活动会话确认流程。
#[tauri::command]
pub async fn desktop_action(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    action: String,
) -> Result<(), String> {
    if is_smoke() || measure_idle() {
        return Err("自动回归不能打开系统程序或关闭主窗口".into());
    }
    let target = match action.as_str() {
        "exit" => return crate::system::exit(&window),
        #[cfg(target_os = "macos")]
        "enableCx" => {
            return tauri::async_runtime::spawn_blocking(move || crate::cli_path::enable_mac(app))
                .await
                .map_err(err)?
        }

        "dataDir" => {
            let path = crate::profiles::directory(&app)?;
            std::fs::create_dir_all(&path).map_err(err)?;
            path
        }
        "appDir" => {
            let exe = std::env::current_exe().map_err(err)?;
            #[cfg(target_os = "macos")]
            let exe = exe
                .ancestors()
                .find(|p| p.extension().is_some_and(|e| e == "app"))
                .unwrap_or(&exe);
            exe.parent().ok_or("找不到应用目录")?.to_path_buf()
        }
        _ => return Err("未知菜单操作".into()),
    };
    crate::sessions::open_path(target).await
}
