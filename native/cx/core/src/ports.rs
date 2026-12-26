//! 先对完整设备列表去重和编号。调用方决定何时枚举，注入的列表不执行系统探测。
use crate::err;
use serde::Serialize;
use std::path::Path;
#[cfg(target_os = "macos")]
use std::sync::Mutex;
#[path = "port_aliases.rs"]
mod aliases;
pub use aliases::{cached_path, AliasCache};
type Result<T> = std::result::Result<T, String>;
#[derive(Serialize, Default, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Port {
    pub path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub display_name: Option<String>,
    #[serde(rename = "type", skip_serializing_if = "Option::is_none")]
    pub kind: Option<&'static str>,
    pub friendly_name: Option<String>,
    pub manufacturer: Option<String>,
    pub serial_number: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub preference_key: Option<String>,
    pub vendor_id: Option<String>,
    pub product_id: Option<String>,
}

// 保留系统提供的设备信息，未知类型交给共享侧栏按路径识别。
fn port_info(info: serialport::SerialPortInfo) -> Port {
    let mut port = Port {
        path: info.port_name,
        ..Default::default()
    };
    match info.port_type {
        serialport::SerialPortType::UsbPort(usb) => {
            port.kind = Some("usb");
            port.friendly_name = usb.product;
            port.manufacturer = usb.manufacturer;
            port.serial_number = usb.serial_number;
            port.vendor_id = Some(format!("{:04X}", usb.vid));
            port.product_id = Some(format!("{:04X}", usb.pid));
        }
        serialport::SerialPortType::BluetoothPort => port.kind = Some("bluetooth"),
        _ => {}
    }
    port
}

// 从 ioreg 输出中按 IOBluetoothDevice 块读取蓝牙串口名称和 callout/dialin 路径。
// 名称只用于显示，连接仍然使用路径。
#[cfg(any(target_os = "macos", test))]
type BluetoothNames = std::collections::BTreeMap<String, String>;
#[cfg(any(target_os = "macos", test))]
fn parse_bluetooth_devices(output: &str) -> BluetoothNames {
    let mut devices = BluetoothNames::new();
    let mut current: Option<String> = None;
    for line in output.lines() {
        if line.contains("+-o IOBluetoothDevice") {
            current = None;
            continue;
        }
        let Some((key, value)) = line.split_once('=') else {
            continue;
        };
        let key = key.trim().trim_start_matches('|').trim();
        let value = value.trim().trim_matches('"');
        if key == "\"BTTTYName\"" {
            current = (!value.is_empty()).then(|| value.to_owned());
        } else if key == "\"IOCalloutDevice\"" || key == "\"IODialinDevice\"" {
            devices.insert(value.to_owned(), current.clone().unwrap_or_default());
        }
    }
    devices
}

#[cfg(any(target_os = "macos", test))]
fn apply_bluetooth_names(ports: &mut [Port], devices: &BluetoothNames) {
    for port in ports {
        let Some(name) = devices.get(&port.path) else {
            continue;
        };
        if port.kind.is_none() {
            port.kind = Some("bluetooth");
        }
        // 系统已返回的 USB 产品名优先；蓝牙名只补空值。
        if port.friendly_name.as_deref().is_none_or(str::is_empty) && !name.is_empty() {
            port.friendly_name = Some(name.clone());
        }
    }
}

// macOS 部分蓝牙设备只上报 Unknown。设备列表不变时复用分类和友好名称，避免反复启动 ioreg。
#[cfg(target_os = "macos")]
fn classify_bluetooth(ports: &mut [Port]) {
    use std::sync::LazyLock;
    static CACHE: LazyLock<Mutex<(Vec<String>, BluetoothNames)>> = LazyLock::new(Default::default);
    let names: Vec<_> = ports
        .iter()
        .filter(|p| matches!(p.kind, None | Some("bluetooth")))
        .map(|p| p.path.clone())
        .collect();
    let Ok(mut cache) = CACHE.lock() else { return };
    if names != cache.0 {
        let Ok(output) = std::process::Command::new("/usr/sbin/ioreg")
            .args(["-r", "-c", "IOBluetoothDevice", "-l", "-w0"])
            .output()
        else {
            return;
        };
        if !output.status.success() {
            return;
        }
        let devices = parse_bluetooth_devices(&String::from_utf8_lossy(&output.stdout));
        *cache = (names, devices);
    }
    apply_bluetooth_names(ports, &cache.1);
}

// macOS 的拨入和拨出节点共享同一串口。只合并后缀完全相同的路径，
// 不按产品名、VID 或设备序号合并，以免隐藏多通道设备。
fn merge_callouts(ports: &mut Vec<Port>) {
    let paths: std::collections::HashSet<_> = ports
        .iter()
        .filter_map(|p| p.path.strip_prefix("/dev/cu.").map(str::to_owned))
        .collect();
    ports.retain(|p| {
        !p.path
            .strip_prefix("/dev/tty.")
            .is_some_and(|s| paths.contains(s))
    });
}
pub fn resolve_port(name: &str, ports: &[Port]) -> Option<String> {
    if cfg!(target_os = "macos") {
        if let Some(suffix) = name.strip_prefix("/dev/tty.") {
            let path = format!("/dev/cu.{suffix}");
            if ports.iter().any(|p| p.path == path) {
                return Some(path);
            }
        }
    }
    ports
        .iter()
        .find(|p| p.path == name)
        .map(|p| p.path.clone())
}
#[test]
fn paired_ports_keep_callout_and_standalone_nodes() {
    let mut ports: Vec<_> = [
        "/dev/tty.a",
        "/dev/cu.a",
        "/dev/tty.b",
        "/dev/cu.c",
        "/dev/ttys000",
    ]
    .into_iter()
    .map(|p| Port {
        path: p.into(),
        ..Default::default()
    })
    .collect();
    merge_callouts(&mut ports);
    assert_eq!(
        ports.iter().map(|p| p.path.as_str()).collect::<Vec<_>>(),
        ["/dev/cu.a", "/dev/tty.b", "/dev/cu.c", "/dev/ttys000"]
    );
    #[cfg(target_os = "macos")]
    assert_eq!(
        resolve_port("/dev/tty.a", &ports).as_deref(),
        Some("/dev/cu.a")
    );
}
pub fn system_ports() -> Result<Vec<Port>> {
    Ok(serialport::available_ports()
        .map_err(err)?
        .into_iter()
        .map(port_info)
        .collect())
}

// 真实设备必须来自枚举。显式 PTY 路径供本机自动化使用，禁止把任意文件伪装成串口。
pub fn pty(name: &str) -> bool {
    let prefix = if cfg!(target_os = "macos") {
        "/dev/ttys"
    } else {
        "/dev/pts/"
    };
    cfg!(unix)
        && name
            .strip_prefix(prefix)
            .is_some_and(|id| !id.is_empty() && id.bytes().all(|b| b.is_ascii_digit()))
}
pub fn reserve(config: &Path, name: &str) -> Result<std::fs::File> {
    use std::fs;
    // 固定 FNV-1a，确保不同 Rust 工具链构建的桌面与 CLI 对同一路径使用同一把锁。
    let h = name.bytes().fold(0xcbf29ce484222325_u64, |hash, b| {
        (hash ^ u64::from(b)).wrapping_mul(0x100000001b3)
    });
    let dir = config.join("serial-locks");
    fs::create_dir_all(&dir).map_err(err)?;
    let file = fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(dir.join(format!("{h:016x}.lock")))
        .map_err(err)?;
    file.try_lock()
        .map_err(|_| format!("串口 {name} 已被占用，请先在原会话断开"))?;
    Ok(file)
}
#[derive(Serialize)]
pub struct Scan {
    pub devices: Vec<Port>,
    pub aliases: std::collections::BTreeMap<String, String>,
}
impl Scan {
    pub fn collect(
        mut devices: Vec<Port>,
        dirs: Option<(&Path, &Path)>,
        system: bool,
        cache: &mut AliasCache,
    ) -> Self {
        devices.sort_by(|a, b| a.path.cmp(&b.path));
        devices.dedup_by(|a, b| a.path == b.path);
        if cfg!(target_os = "macos") {
            merge_callouts(&mut devices);
        }
        #[cfg(target_os = "macos")]
        if system {
            classify_bluetooth(&mut devices)
        }
        let aliases = if let Some((dir, old)) = dirs.filter(|_| cfg!(unix)) {
            cache.load(dir, old, &devices, system).unwrap_or_else(|e| {
                eprintln!("读取串口编号失败，保留原始路径 {e}");
                Default::default()
            })
        } else {
            Default::default()
        };
        // 同一 USB 转串口芯片可能给多个接口上报同一序列号。只有三项齐全且在本次枚举中唯一才可跨路径恢复参数。
        let mut counts = std::collections::HashMap::new();
        for port in &mut devices {
            port.preference_key = match (&port.vendor_id, &port.product_id, &port.serial_number) {
                (Some(vid), Some(pid), Some(sn))
                    if vid.len() == 4
                        && pid.len() == 4
                        && !sn.trim().is_empty()
                        && sn.len() <= 128
                        && !sn.chars().any(char::is_control) =>
                {
                    let key = format!(
                        "@usb/{}/{}/{}",
                        vid.to_ascii_uppercase(),
                        pid.to_ascii_uppercase(),
                        sn
                    );
                    *counts.entry(key.clone()).or_insert(0) += 1;
                    Some(key)
                }
                _ => None,
            };
        }
        for port in &mut devices {
            if port.preference_key.as_ref().is_some_and(|k| counts[k] > 1) {
                port.preference_key = None
            }
            port.display_name = aliases.get(&port.path).cloned();
        }
        Self { devices, aliases }
    }
    // 只在在线设备中反查，历史别名和列表行号都不能成为写入目标。
    pub fn resolve(&self, target: &str) -> Result<&Port> {
        let query = if !target.is_empty() && target.bytes().all(|b| b.is_ascii_digit()) {
            format!("COM{target}")
        } else {
            target.to_owned()
        };
        let path = resolve_port(target, &self.devices);
        let mut found = self.devices.iter().filter(|p| {
            Some(&p.path) == path.as_ref()
                || p.display_name
                    .as_deref()
                    .unwrap_or(&p.path)
                    .eq_ignore_ascii_case(&query)
                    && query.to_ascii_uppercase().starts_with("COM")
        });
        let first = found
            .next()
            .ok_or_else(|| format!("设备 {target} 离线或未找到，请用 cx ls -l 检查"))?;
        if found.next().is_some() {
            return Err("目标不唯一，请使用设备路径".into());
        }
        Ok(first)
    }
}
#[cfg(test)]
mod tests {
    #[test]
    fn usb_preferences_follow_only_a_unique_vid_pid_serial() {
        let port = |path: &str, sn: &str| super::Port {
            path: path.into(),
            vendor_id: Some("1a86".into()),
            product_id: Some("7523".into()),
            serial_number: Some(sn.into()),
            ..Default::default()
        };
        let keys = |ports| {
            super::Scan::collect(ports, None, false, &mut super::AliasCache::default())
                .devices
                .into_iter()
                .map(|p| p.preference_key)
                .collect::<Vec<_>>()
        };
        let first = keys(vec![port("COM3", "X")]);
        assert_eq!(first, keys(vec![port("COM8", "X")]));
        assert_ne!(first, keys(vec![port("COM3", "Y")]));
        assert_eq!(
            keys(vec![port("COM3", "X"), port("COM8", "X")]),
            vec![None, None]
        );
        assert_eq!(keys(vec![port("COM3", "")]), vec![None]);
    }
    #[test]
    fn macos_bluetooth_names_follow_callout_and_dialin_paths() {
        let output = r#"
+-o IOBluetoothDevice  <class IOBluetoothDevice>
  | {
  |   "BTTTYName" = "Hearset & Console"
  | }
  +-o IOSerialBSDClient
      | {
      |   "IOCalloutDevice" = "/dev/cu.Hearset"
      |   "IODialinDevice" = "/dev/tty.Hearset"
      | }
+-o IOBluetoothDevice  <class IOBluetoothDevice>
  | {
  |   "BTTTYName" = "Sensor"
  | }
  +-o IOSerialBSDClient
      | {
      |   "IOCalloutDevice" = "/dev/cu.Sensor"
      | }
+-o IOBluetoothDevice  <class IOBluetoothDevice>
  | {
  | }
  +-o IOSerialBSDClient
      | {
      |   "IOCalloutDevice" = "/dev/cu.Unknown"
      | }
"#;
        let names = super::parse_bluetooth_devices(output);
        assert_eq!(
            names.get("/dev/cu.Hearset").map(String::as_str),
            Some("Hearset & Console")
        );
        assert_eq!(
            names.get("/dev/tty.Hearset").map(String::as_str),
            Some("Hearset & Console")
        );
        assert_eq!(
            names.get("/dev/cu.Sensor").map(String::as_str),
            Some("Sensor")
        );
        assert_eq!(names.get("/dev/cu.Unknown").map(String::as_str), Some(""));
    }
    #[test]
    fn bluetooth_names_preserve_system_classification_and_existing_names() {
        let devices = std::collections::BTreeMap::from([
            ("/dev/cu.Headset".to_string(), "Hearset".to_string()),
            ("/dev/cu.NoName".to_string(), String::new()),
            ("/dev/cu.Empty".to_string(), "Empty".to_string()),
        ]);
        let mut ports = vec![
            super::Port {
                path: "/dev/cu.Headset".into(),
                kind: Some("bluetooth"),
                ..Default::default()
            },
            super::Port {
                path: "/dev/cu.NoName".into(),
                ..Default::default()
            },
            super::Port {
                path: "/dev/cu.Usb".into(),
                kind: Some("usb"),
                friendly_name: Some("USB UART".into()),
                ..Default::default()
            },
            super::Port {
                path: "/dev/cu.Empty".into(),
                kind: Some("bluetooth"),
                friendly_name: Some(String::new()),
                ..Default::default()
            },
        ];
        super::apply_bluetooth_names(&mut ports, &devices);
        assert_eq!(ports[0].kind, Some("bluetooth"));
        assert_eq!(ports[0].friendly_name.as_deref(), Some("Hearset"));
        assert_eq!(ports[1].kind, Some("bluetooth"));
        assert_eq!(ports[1].friendly_name, None);
        assert_eq!(ports[2].kind, Some("usb"));
        assert_eq!(ports[2].friendly_name.as_deref(), Some("USB UART"));
        assert_eq!(ports[3].friendly_name.as_deref(), Some("Empty"));
    }
    #[test]
    fn bluetooth_keeps_system_classification() {
        let port = super::port_info(serialport::SerialPortInfo {
            port_name: "/dev/cu.Headset".into(),
            port_type: serialport::SerialPortType::BluetoothPort,
        });
        assert_eq!(port.kind, Some("bluetooth"));
        assert_eq!(serde_json::to_value(port).unwrap()["type"], "bluetooth");
    }
    #[test]
    #[ignore = "手动检查本机串口，只枚举，不打开设备"]
    fn inspect_serial_ports() {
        for port in super::system_ports().unwrap() {
            println!("{} {:?}", port.path, port.kind);
        }
    }

    #[test]
    fn system_com_number_is_not_an_index() {
        let scan = super::Scan::collect(
            vec![super::Port {
                path: "COM10".into(),
                ..Default::default()
            }],
            None,
            false,
            &mut Default::default(),
        );
        assert_eq!(scan.resolve("10").unwrap().path, "COM10");
        assert!(scan.resolve("1").is_err());
    }
}
