//! 串口偏好不包含密码、输入内容、终端外观。两个入口均按目录锁定，锁内重读合并。
use crate::{err, serial::Params, storage};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{collections::BTreeMap, fs::File, path::Path};
type Result<T> = std::result::Result<T, String>;

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct SerialPreferences {
    pub baud: u32,
    pub line_ending: String,
    pub auto_newline: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub crc_method: Option<String>,
    #[serde(flatten)]
    pub params: Params,
}
impl Default for SerialPreferences {
    fn default() -> Self {
        Self {
            baud: 9600,
            line_ending: "CRLF".into(),
            auto_newline: true,
            crc_method: None,
            params: Params::default(),
        }
    }
}
impl SerialPreferences {
    pub fn valid(&self) -> bool {
        self.baud > 0
            && matches!(self.line_ending.as_str(), "CR" | "LF" | "CRLF")
            && self.params.valid()
    }
    pub fn ending(&self) -> &str {
        if self.auto_newline {
            &self.line_ending
        } else {
            "none"
        }
    }
}
pub type Rows = BTreeMap<String, SerialPreferences>;
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Preferences {
    version: u32,
    ports: Rows,
}
const FILE: &str = "serial-preferences.json";
pub fn load(dir: &Path) -> Result<Rows> {
    let file = match File::open(dir.join(FILE)) {
        Ok(f) => f,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Rows::new()),
        Err(e) => return Err(err(e)),
    };
    let p: Preferences = serde_json::from_slice(&storage::bounded(file)?).map_err(err)?;
    if p.version != 1 || !p.ports.values().all(SerialPreferences::valid) {
        return Err("串口偏好损坏或版本过新".into());
    }
    Ok(p.ports)
}
pub fn merge(dir: &Path, incoming: Rows, only_missing: bool) -> Result<Rows> {
    let _lock = storage::lock(dir, "serial-preferences.lock")?;
    let mut ports = load(dir)?;
    let mut changed = false;
    for (name, v) in incoming {
        if name.is_empty() || name.len() > 512 || name.chars().any(char::is_control) || !v.valid() {
            return Err("串口偏好无效".into());
        }
        if only_missing && ports.contains_key(&name) || ports.get(&name) == Some(&v) {
            continue;
        }
        ports.insert(name, v);
        changed = true;
    }
    let data = Preferences { version: 1, ports };
    if changed {
        storage::save(&dir.join(FILE), &data)?
    }
    Ok(data.ports)
}

// 按标签读取串口配置。其他协议原样保留在磁盘，绝不把凭据读入命令输出。
pub fn profile(dir: &Path, name: &str) -> Result<Option<Value>> {
    let file = match File::open(dir.join("profiles.json")) {
        Ok(f) => f,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(err(e)),
    };
    let entries: Vec<Value> = serde_json::from_slice(&storage::bounded(file)?).map_err(err)?;
    let mut found = entries.into_iter().filter(|e| e["label"] == name);
    let Some(row) = found.next() else {
        return Ok(None);
    };
    if found.next().is_some() {
        return Err("同名连接不唯一".into());
    }
    if row["endpoint"]["kind"] != "serial" {
        return Err("该连接不是串口".into());
    }
    Ok(Some(row["endpoint"].clone()))
}

#[test]
fn migration_is_private_locked_and_idempotent() {
    let dir = tempfile::tempdir().unwrap();
    let prefs: SerialPreferences =
        serde_json::from_str(r#"{"baud":19200,"password":"secret","fontSize":19,"parity":"odd"}"#)
            .unwrap();
    assert_eq!(prefs.params.parity, "odd");
    merge(
        dir.path(),
        Rows::from([("COM2".into(), prefs.clone())]),
        true,
    )
    .unwrap();
    merge(
        dir.path(),
        Rows::from([("COM2".into(), Default::default())]),
        true,
    )
    .unwrap();
    assert_eq!(load(dir.path()).unwrap()["COM2"], prefs);
    let path = dir.path().join(FILE);
    assert!(!std::fs::read_to_string(&path).unwrap().contains("secret"));
    std::fs::write(&path, "bad").unwrap();
    assert!(merge(dir.path(), Rows::new(), false).is_err());
    assert_eq!(std::fs::read_to_string(path).unwrap(), "bad");
}
