//! COM 编号是显示名称。设备枚举、占用判断和连接始终使用操作系统的原始路径。
use super::Port;
use crate::{err, storage};
use serde::{Deserialize, Serialize};
use std::{collections::BTreeMap, fs, path::Path};

// 旧版用记录下标加一作为编号。只追加，不能按当前在线列表重新编号。
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
struct Record {
    path: String,
    device: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    location_id: Option<String>,
}
type Names = BTreeMap<String, String>;

fn mac_path(path: &str) -> String {
    path.strip_prefix("/dev/tty.")
        .map(|s| format!("/dev/cu.{s}"))
        .unwrap_or_else(|| path.into())
}

fn identity(vid: Option<&str>, pid: Option<&str>, key: &str) -> String {
    serde_json::json!([
        vid.map(str::to_ascii_lowercase),
        pid.map(str::to_ascii_lowercase),
        key
    ])
    .to_string()
}

fn legacy(dir: &Path) -> Vec<Record> {
    let file = dir.join("com-settings.json");
    let Some(mut settings) = file
        .symlink_metadata()
        .ok()
        .filter(|m| m.is_file() && m.len() <= 4 * 1024 * 1024)
        .and_then(|_| fs::read(file).ok())
        .and_then(|b| serde_json::from_slice::<serde_json::Value>(&b).ok())
    else {
        return vec![];
    };
    let mut records: Vec<Record> =
        serde_json::from_value(settings["macUsbAliases"].take()).unwrap_or_default();
    for row in &mut records {
        // Electron 的 VID/PID 有小写和空值两种写法，tty、cu 配对后沿用原编号。
        if let Ok([vid, pid, Some(key)]) = serde_json::from_str::<[Option<String>; 3]>(&row.device)
        {
            row.device = identity(vid.as_deref(), pid.as_deref(), &mac_path(&key));
        }
    }
    records
}

// Linux 的 ttyUSB 序号会随插入顺序变化。by-id 通常还带接口号，能区分同一适配器的多个通道。
fn by_id(root: &Path) -> Names {
    let mut ids = Names::new();
    if let Ok(entries) = fs::read_dir(root) {
        for entry in entries.flatten() {
            if let (Ok(target), Some(id)) =
                (entry.path().canonicalize(), entry.file_name().to_str())
            {
                let path = target.to_string_lossy().into_owned();
                if ids.get(&path).is_none_or(|old| id < old.as_str()) {
                    ids.insert(path, id.to_owned());
                }
            }
        }
    }
    ids
}

fn detect(ports: &[Port], ids: &Names) -> Vec<Record> {
    let mut sorted: Vec<_> = ports.iter().collect();
    // 新安装先为 USB 适配器编号，再处理蓝牙、系统调试口和其他串口。
    sorted.sort_by_key(|p| {
        (
            !(p.kind == Some("usb")
                || ids.contains_key(&p.path)
                || [
                    "/dev/cu.usb",
                    "/dev/tty.usb",
                    "/dev/ttyUSB",
                    "/dev/ttyACM",
                    "/dev/ttyWCH",
                    "/dev/ttyXRUSB",
                ]
                .iter()
                .any(|prefix| p.path.starts_with(prefix))),
            &p.path,
        )
    });
    sorted
        .into_iter()
        .map(|port| {
            let device = if let Some(id) = ids.get(&port.path) {
                format!("by-id:{id}")
            } else {
                let serial = port.serial_number.as_deref().filter(|s| !s.is_empty());
                identity(
                    port.vendor_id.as_deref(),
                    port.product_id.as_deref(),
                    serial.unwrap_or(&mac_path(&port.path)),
                )
            };
            Record {
                path: port.path.clone(),
                device,
                location_id: None,
            }
        })
        .collect()
}

fn assign(records: &mut Vec<Record>, current: &[Record]) -> Names {
    let mut names = Names::new();
    // 先匹配设备身份和路径。不能因为路径被另一台设备复用，就把旧编号让给新设备。
    for row in current {
        let previous: Vec<_> = records
            .iter()
            .enumerate()
            .filter(|(_, r)| r.device == row.device)
            .collect();
        let unique = current.iter().filter(|d| d.device == row.device).count() == 1;
        let index = previous
            .iter()
            .find(|(_, r)| r.path == row.path)
            .or_else(|| {
                previous
                    .iter()
                    .find(|(_, r)| mac_path(&r.path) == mac_path(&row.path))
            })
            .or_else(|| (unique && previous.len() == 1).then(|| &previous[0]))
            .map(|(n, _)| *n);
        let slot = if let Some(n) = index {
            records[n].path.clone_from(&row.path);
            n
        } else {
            records.push(row.clone());
            records.len() - 1
        };
        names.insert(row.path.clone(), format!("COM{}", slot + 1));
    }
    // 离线标签继续显示上次的编号。活跃路径优先，防止显示被历史记录覆盖。
    for (i, record) in records.iter().enumerate().rev() {
        names
            .entry(record.path.clone())
            .or_insert_with(|| format!("COM{}", i + 1));
    }
    names
}

// 离线预演只读已经持久化的本机编号。禁止枚举、检查设备路径或写入编号表。
pub fn cached_path(dir: &Path, number: usize) -> Result<Option<String>, String> {
    let Some(index) = number.checked_sub(1) else {
        return Err("COM 编号从 1 开始".into());
    };
    let f = match fs::File::open(dir.join("serial-aliases.json")) {
        Ok(f) => f,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(err(e)),
    };
    let rows: Vec<Record> = serde_json::from_slice(&storage::bounded(f)?).map_err(err)?;
    Ok(rows.get(index).map(|r| r.path.clone()))
}

fn update(dir: &Path, old: &Path, current: &[Record]) -> Result<Names, String> {
    let file = dir.join("serial-aliases.json");
    if current.is_empty() && !file.exists() {
        return Ok(assign(&mut legacy(old), current));
    }
    // 同机打开多个窗口时串行分配编号。读坏文件直接返回，绝不覆盖原表。
    let _lock = storage::lock(dir, "serial-aliases.lock")?;
    let mut records: Vec<Record> = match fs::File::open(&file) {
        Ok(f) => serde_json::from_slice(&storage::bounded(f)?).map_err(err)?,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => legacy(old),
        Err(e) => return Err(err(e)),
    };
    let before = records.clone();
    let names = assign(&mut records, current);
    if before != records || (!file.exists() && !records.is_empty()) {
        storage::save(&file, &records)?;
    }
    Ok(names)
}

// 缓存属于单个宿主和配置目录，离线样本绝不读取系统 by-id。
#[derive(Default)]
pub struct AliasCache(Option<(std::path::PathBuf, Vec<Record>, Names)>);
impl AliasCache {
    pub(super) fn load(
        &mut self,
        dir: &Path,
        legacy: &Path,
        ports: &[Port],
        system: bool,
    ) -> Result<Names, String> {
        let ids = if cfg!(target_os = "linux") && system {
            by_id(Path::new("/dev/serial/by-id"))
        } else {
            Names::new()
        };
        let current = detect(ports, &ids);
        if let Some((root, previous, names)) = &self.0 {
            if root == dir && *previous == current {
                return Ok(names.clone());
            }
        }
        let names = update(dir, legacy, &current)?;
        self.0 = Some((dir.to_path_buf(), current, names.clone()));
        Ok(names)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn device(path: &str, serial: &str) -> Port {
        Port {
            path: path.into(),
            serial_number: Some(serial.into()),
            vendor_id: Some("ABCD".into()),
            product_id: Some("6001".into()),
            kind: Some("usb"),
            ..Default::default()
        }
    }

    #[test]
    fn legacy_pair_unplug_and_replacement() {
        let tmp = tempfile::tempdir().unwrap();
        let old = tmp.path().join("old");
        fs::create_dir(&old).unwrap();
        let data = serde_json::json!({"macUsbAliases":[
            {"device":"[null,null,\"removed\"]","path":"/dev/cu.removed"},
            {"device":"[\"abcd\",\"6001\",\"S\"]","path":"/dev/tty.usbserial-S"}
        ]})
        .to_string();
        fs::write(old.join("com-settings.json"), &data).unwrap();
        let get = |ports: &[Port]| update(tmp.path(), &old, &detect(ports, &Names::new())).unwrap();
        let path = "/dev/cu.usbserial-S";
        let names = get(&[
            Port {
                path: "/dev/cu.Bluetooth".into(),
                ..Default::default()
            },
            device(path, "S"),
        ]);
        assert_eq!(names[path], "COM2");
        assert_eq!(get(&[])[path], "COM2");
        let names = get(&[device(path, "NEW"), device("/dev/cu.moved", "S")]);
        assert_eq!(names["/dev/cu.moved"], "COM2");
        assert_eq!(names[path], "COM4");
        assert_eq!(
            fs::read_to_string(old.join("com-settings.json")).unwrap(),
            data
        );
        let file = tmp.path().join("serial-aliases.json");
        fs::write(&file, "bad").unwrap();
        assert!(update(tmp.path(), &old, &[]).is_err());
        assert_eq!(fs::read_to_string(file).unwrap(), "bad");
    }

    #[test]
    fn linux_interfaces_follow_by_id_and_avoid_collisions() {
        let a = "/dev/ttyUSB0";
        let b = "/dev/ttyUSB1";
        let ports = [device(b, "same"), device(a, "same")];
        let mut records = vec![];
        let ids = Names::from([(a.into(), "usb-if00".into()), (b.into(), "usb-if01".into())]);
        assert_eq!(assign(&mut records, &detect(&ports, &ids))[a], "COM1");
        let swapped = Names::from([(b.into(), "usb-if00".into()), (a.into(), "usb-if01".into())]);
        assert_eq!(assign(&mut records, &detect(&ports, &swapped))[b], "COM1");
        for serial in ["same", ""] {
            let mut records = vec![];
            let ports = [device(b, serial), device(a, serial)];
            let names = assign(&mut records, &detect(&ports, &Names::new()));
            assert_ne!(names[a], names[b]);
            assert_eq!(
                assign(&mut records, &detect(&ports[..1], &Names::new()))[b],
                names[b]
            );
        }
    }
}
