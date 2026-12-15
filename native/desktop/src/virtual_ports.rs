//! com0com 的驱动管理只接受已安装的 setupc.exe，命令参数分开传递，拒绝任意路径和命令。
use serde_json::{json, Value};
type Result<T> = std::result::Result<T, String>;
fn name(input: &str) -> Result<String> {
    let value = input.trim().to_ascii_uppercase();
    if value.strip_prefix("COM").is_some_and(|s| {
        !s.starts_with('0') && s.bytes().all(|b| b.is_ascii_digit()) && s.parse::<u32>().is_ok()
    }) {
        Ok(value)
    } else {
        Err("端口名应为 COM 加正整数".into())
    }
}
fn pair(id: &str) -> Result<u32> {
    id.strip_prefix("CNCA")
        .or_else(|| id.strip_prefix("CNCB"))
        .and_then(|n| n.parse().ok())
        .ok_or("无效的端口编号".into())
}
fn parse(text: &str) -> Vec<Value> {
    text.lines()
        .filter_map(|line| {
            let (id, settings) = line.trim().split_once(char::is_whitespace)?;
            let number = pair(id).ok()?;
            let mut row = json!({"id":id,"pair":number});
            for part in settings.trim().split(',') {
                if let Some((k, v)) = part.split_once('=') {
                    let (k, v) = (k.trim(), v.trim());
                    match k {
                        "PortName" => row[k] = json!(v),
                        "EmuBR" | "EmuOverrun" | "PlugInMode" | "ExclusiveMode" | "HiddenMode" => {
                            row[k] = json!(v.eq_ignore_ascii_case("yes"))
                        }
                        "AddRTTO" | "AddRITO" => {
                            row[k] = json!(v.parse::<u32>().unwrap_or_default())
                        }
                        "EmuNoise" => row[k] = json!(v.parse::<f64>().unwrap_or_default()),
                        _ => {}
                    }
                }
            }
            row["PortName"].is_string().then_some(row)
        })
        .collect()
}
fn arguments(action: &str, params: &Value, ports: &[Value]) -> Result<Vec<String>> {
    let id = params["id"].as_str().unwrap_or_default();
    if action == "list" {
        return Ok(vec!["list".into()]);
    }
    if action != "install"
        && !ports
            .iter()
            .any(|p| p["id"] == id && p["PortName"] == params["previous"])
    {
        return Err("端口已变化，请刷新".into());
    }
    if action == "remove" {
        // 删除作用于整对端口，另一端被更名或重新分配时也必须重新确认。
        let number = pair(id)?;
        let other = ports
            .iter()
            .find(|p| p["pair"] == number && p["id"] != id)
            .ok_or("未找到完整端口对")?;
        if other["PortName"] != params["peer"] {
            return Err("端口对已变化，请刷新".into());
        }
        return Ok(vec!["remove".into(), number.to_string()]);
    }
    let validate = |key: &str| -> Result<String> {
        let n = name(params[key].as_str().unwrap_or_default())?;
        if ports.iter().any(|p| {
            (action == "install" || p["id"] != id)
                && p["PortName"]
                    .as_str()
                    .is_some_and(|s| s.eq_ignore_ascii_case(&n))
        }) {
            return Err("端口已使用".into());
        }
        Ok(format!("PortName={n}"))
    };
    let mut a = validate("PortName")?;
    if action == "install" {
        let b = validate("other")?;
        if a == b {
            return Err("请选择两个不同端口".into());
        }
        return Ok(vec![action.into(), a, b]);
    }
    if action != "change" {
        return Err("未知操作".into());
    }
    for key in [
        "EmuBR",
        "EmuOverrun",
        "PlugInMode",
        "ExclusiveMode",
        "HiddenMode",
    ] {
        let value = if params[key] == true { "yes" } else { "no" };
        a.push_str(&format!(",{key}={value}"));
    }
    for key in ["AddRTTO", "AddRITO"] {
        let n = params
            .get(key)
            .map_or(Some(0), Value::as_u64)
            .filter(|v| *v <= i32::MAX as u64)
            .ok_or("超时无效")?;
        a.push_str(&format!(",{key}={n}"));
    }
    let noise = params
        .get("EmuNoise")
        .map_or(Some(0.), Value::as_f64)
        .filter(|v| (0.0..=0.99999999).contains(v))
        .ok_or("误码概率无效")?;
    a.push_str(&format!(",EmuNoise={noise:.8}"));
    Ok(vec![action.into(), id.into(), a])
}

#[cfg(windows)]
fn executable() -> Result<std::path::PathBuf> {
    use winreg::{
        enums::{HKEY_LOCAL_MACHINE, KEY_READ, KEY_WOW64_32KEY, KEY_WOW64_64KEY},
        RegKey,
    };
    let base = RegKey::predef(HKEY_LOCAL_MACHINE);
    for view in [KEY_WOW64_64KEY, KEY_WOW64_32KEY] {
        if let Ok(entries) = base.open_subkey_with_flags(
            r"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall",
            KEY_READ | view,
        ) {
            for key in entries.enum_keys().flatten() {
                let Ok(entry) = entries.open_subkey(&key) else {
                    continue;
                };
                let display = entry
                    .get_value::<String, _>("DisplayName")
                    .unwrap_or_default();
                if !display.to_lowercase().contains("com0com") {
                    continue;
                }
                if let Ok(location) = entry.get_value::<String, _>("InstallLocation") {
                    let path = std::path::PathBuf::from(location).join("setupc.exe");
                    if path.is_absolute() && path.is_file() {
                        return Ok(path);
                    }
                }
            }
        }
    }
    Err("未找到 com0com，请先安装签名驱动".into())
}
#[cfg(not(windows))]
fn executable() -> Result<std::path::PathBuf> {
    Err("虚拟串口管理仅支持 Windows".into())
}
#[cfg(windows)]
fn install_driver() -> Result<()> {
    use std::os::windows::process::CommandExt;
    // 只运行主线随包的固定安装器，临时目录在安装器退出后释放。
    let dir = tempfile::tempdir().map_err(crate::err)?;
    let installer = dir.path().join("setup.exe");
    std::fs::write(
        &installer,
        include_bytes!("../../../apps/superconnectx/resources/exe/setup.exe"),
    )
    .map_err(crate::err)?;
    let shell = std::path::PathBuf::from(std::env::var_os("SystemRoot").ok_or("缺少系统目录")?)
        .join("System32/WindowsPowerShell/v1.0/powershell.exe");
    let launch = concat!(
        "$ErrorActionPreference='Stop'; ",
        "$p=Start-Process -FilePath $env:SCX_DRIVER_INSTALLER -Verb RunAs -Wait -PassThru; ",
        "exit $p.ExitCode"
    );
    let status = std::process::Command::new(shell)
        .args(["-NoProfile", "-NonInteractive", "-Command", launch])
        .env("SCX_DRIVER_INSTALLER", &installer)
        .creation_flags(0x08000000)
        .status()
        .map_err(crate::err)?;
    if !status.success() {
        return Err("驱动安装取消或失败".into());
    }
    Ok(())
}

#[tauri::command]
pub async fn virtual_ports(action: String, params: Value) -> Result<Vec<Value>> {
    #[cfg(windows)]
    use std::os::windows::process::CommandExt;
    if crate::is_smoke() || crate::measure_idle() {
        return Err("测试不操作系统驱动".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        static LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
        let _guard = LOCK.try_lock().map_err(|_| "正在管理端口")?;
        #[cfg(windows)]
        if action == "setup" {
            install_driver()?;
        }
        let exe = executable()?;
        let run = |args: Vec<String>| -> Result<Vec<Value>> {
            let mut command = std::process::Command::new(&exe);
            #[cfg(windows)]
            command.creation_flags(0x08000000);
            let output = command.args(args).output().map_err(crate::err)?;
            if !output.status.success() {
                return Err(format!(
                    "com0com 操作失败，请检查驱动、管理员权限和端口占用（{}）",
                    output.status
                ));
            }
            Ok(parse(&String::from_utf8_lossy(&output.stdout)))
        };
        let before = run(vec!["list".into()])?;
        if action == "list" || action == "setup" {
            return Ok(before);
        }
        run(arguments(&action, &params, &before)?)?;
        run(vec!["list".into()])
    })
    .await
    .map_err(crate::err)?
}

#[test]
fn driver_parameters_and_stale_pair() {
    let rows = parse(" CNCA0 PortName=COM7,EmuBR=yes\r\n CNCB0 PortName=COM8");
    assert_eq!(rows[0]["EmuBR"], true);
    let mut row = rows[0].clone();
    row["previous"] = json!("COM7");
    row["peer"] = json!("COM9");
    assert!(arguments("remove", &row, &rows).is_err());
    row["peer"] = json!("COM8");
    assert_eq!(arguments("remove", &row, &rows).unwrap(), ["remove", "0"]);
    assert!(arguments("change", &row, &rows).unwrap()[2].contains("EmuBR=yes"));
    row["previous"] = json!("COM9");
    assert!(arguments("remove", &row, &rows).is_err());
    for other in ["COM8", "COM0", "COM10", "COM11;", "COM-1"] {
        assert!(arguments("install", &json!({"PortName":"COM10","other":other}), &rows).is_err());
    }
}
