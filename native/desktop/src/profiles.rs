//! 只持久化连接参数。导入时按字段重建端点，不复制密码、私钥路径或旧版凭据。
use crate::{err, is_smoke, measure_idle, transport::Endpoint};
use serde::{Deserialize, Serialize};
use serde_json::Value;
#[cfg(test)]
use std::fs;
use std::{
    fs::File,
    path::{Path, PathBuf},
    sync::Mutex,
};
use tauri::{AppHandle, Manager};
use tauri_plugin_dialog::DialogExt;

pub(crate) use scx_core::storage::{bounded, save, LIMIT};
pub(crate) static LOCK: Mutex<()> = Mutex::new(());
type Result<T> = std::result::Result<T, String>;
#[derive(Serialize, Deserialize)]
pub struct Profile {
    // 与旧版 MCP 的数字连接编号兼容。旧预览版没有编号，下次编辑保存时再分配。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    id: Option<u64>,
    label: String,
    #[serde(default)]
    history: Option<i32>,
    endpoint: Endpoint,
}
#[derive(Serialize)]
pub struct Report {
    items: Vec<Profile>,
    skipped: usize,
    added: usize,
}
fn valid(v: &str, max: usize) -> bool {
    !v.trim().is_empty() && v.len() <= max && !v.chars().any(char::is_control)
}
impl Profile {
    fn valid(&self) -> bool {
        self.id.is_none_or(|n| (1..=9007199254740991).contains(&n))
            && valid(&self.label, 128)
            && matches!(self.history, None | Some(-1 | 0 | 1000 | 3000 | 10000))
            && match &self.endpoint {
                Endpoint::Loop => true,
                Endpoint::Ftp {
                    host,
                    port,
                    user,
                    mode,
                    permissions,
                } => {
                    valid(host, 255)
                        && *port > 0
                        && user.len() <= 128
                        && !user.chars().any(char::is_control)
                        && matches!(mode.as_str(), "client" | "server")
                        && crate::ftp_access::valid(permissions)
                }
                Endpoint::Serial { name, baud, params } => {
                    valid(name, 512) && *baud > 0 && params.valid()
                }
                Endpoint::Tcp { host, port } | Endpoint::Udp { host, port } => {
                    valid(host, 255) && *port > 0
                }
                Endpoint::Telnet {
                    host,
                    port,
                    encoding,
                } => {
                    valid(host, 255) && *port > 0 && crate::serial::Codec::telnet(encoding).is_ok()
                }
                Endpoint::Ssh {
                    host,
                    port,
                    user,
                    pin,
                    password,
                    ..
                } => {
                    valid(host, 255)
                        && *port > 0
                        && valid(user, 128)
                        && pin.len() <= 128
                        && password.is_empty()
                }
            }
    }
}

fn legacy(row: &Value) -> Option<Profile> {
    let label = row.get("name")?.as_str()?.trim().to_string();
    let kind = row.get("connectionType")?.as_str()?;
    let endpoint = if kind == "loop" {
        Endpoint::Loop
    } else if kind == "com" {
        let params = serde_json::from_value(row.clone()).ok()?;
        Endpoint::Serial {
            params,
            name: row.get("comName")?.as_str()?.into(),
            baud: row.get("baudRate")?.as_u64()?.try_into().ok()?,
        }
    } else {
        // 旧版服务端可省略监听地址，默认仅允许本机访问。
        let host = match row["host"].as_str().map(str::trim) {
            Some(host) if !host.is_empty() => host.to_owned(),
            _ if kind == "ftp" && row["ftpMode"] == "server" => "127.0.0.1".to_owned(),
            _ => return None,
        };
        let port = row.get("port")?.as_u64()?.try_into().ok()?;
        match kind {
            "ftp" => Endpoint::Ftp {
                host,
                port,
                user: row["username"].as_str().unwrap_or("").to_owned(),
                mode: row["ftpMode"].as_str().unwrap_or("client").to_owned(),
                permissions: if row["ftpPermissions"].is_null() {
                    crate::ftp_access::defaults()
                } else {
                    serde_json::from_value(row["ftpPermissions"].clone()).ok()?
                },
            },
            "tcp" => Endpoint::Tcp { host, port },
            "udp" => Endpoint::Udp { host, port },
            "telnet" => Endpoint::Telnet {
                host,
                port,
                encoding: row["encoding"]
                    .as_str()
                    .filter(|s| !s.is_empty())
                    .unwrap_or("utf8")
                    .to_ascii_lowercase(),
            },
            "ssh" => Endpoint::Ssh {
                host,
                port,
                user: row.get("username")?.as_str()?.into(),
                pin: String::new(),
                password: String::new(),
                credential: Default::default(),
                use_key: row["authMethod"] == "key",
            },
            _ => return None,
        }
    };
    Some(Profile {
        id: row["id"]
            .as_u64()
            .filter(|n| (1..=9007199254740991).contains(n)),
        label,
        endpoint,
        history: None,
    })
}

// 仅流式读取固定条目，不释放压缩包内的文件。对解压后的内容再设上限。
pub(crate) fn import(path: &Path, key: &str) -> Result<Vec<Value>> {
    let input = File::open(path).map_err(err)?;
    let bytes = if path
        .extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case("zip"))
    {
        if input.metadata().map_err(err)?.len() > 64 * 1024 * 1024 {
            return Err("导入包超过 64 MiB".into());
        }
        let mut archive = zip::ZipArchive::new(input).map_err(err)?;
        let json = archive
            .by_name(&format!("{key}.json"))
            .map_err(|_| format!("导出包缺少 {key}.json"))?;
        bounded(json)?
    } else {
        bounded(input)?
    };
    let mut value: Value = serde_json::from_slice(&bytes).map_err(err)?;
    let rows = if value.is_array() {
        value
    } else if value["type"] == key {
        value["data"].take()
    } else {
        value[key].take()
    };
    serde_json::from_value(rows).map_err(|_| format!("无法识别 {key} 列表"))
}

// 本机迁移只接受固定目录下的普通文件。格式损坏或文件缺失时不写入目标库。
pub(crate) fn local_rows(dir: &Path, file: &str, key: &str) -> Result<Vec<Value>> {
    let path = dir.join(file);
    let meta = path
        .symlink_metadata()
        .map_err(|_| format!("未找到旧版 {file}"))?;
    if !meta.is_file() || meta.len() > LIMIT {
        return Err(format!("旧版 {file} 不是普通文件或超过 2 MiB"));
    }
    import(&path, key)
}

pub(crate) fn load(path: &Path) -> Result<Vec<Profile>> {
    let file = match File::open(path) {
        Ok(f) => f,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(vec![]),
        Err(e) => return Err(err(e)),
    };
    let items: Vec<Profile> = serde_json::from_slice(&bounded(file)?).map_err(err)?;
    if !items.iter().all(Profile::valid) {
        return Err("连接配置损坏，已停止写入".into());
    }
    Ok(items)
}
#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "lowercase")]
pub enum Change {
    List,
    Add { profile: Profile },
    Edit { original: String, profile: Profile },
    Delete { label: String },
    Import,
    Local,
}
// 不能用列表下标作为连接身份。删除、改名或重新排序都不能把旧请求定向到别的设备。
fn assign_id(used: &mut std::collections::HashSet<u64>, preferred: Option<u64>) -> Result<u64> {
    if let Some(id) = preferred.filter(|n| used.insert(*n)) {
        return Ok(id);
    }
    loop {
        let mut bytes = [0; 8];
        getrandom::fill(&mut bytes).map_err(err)?;
        // 保持在 JavaScript 安全整数范围内，避开旧库常用的自增编号及毫秒时间戳。
        let id = (u64::from_le_bytes(bytes) & ((1 << 52) - 1)) | (1 << 52);
        if used.insert(id) {
            return Ok(id);
        }
    }
}
fn update(path: &Path, change: Change, rows: Vec<Value>) -> Result<Report> {
    let _guard = LOCK.lock().map_err(err)?;
    let _library = scx_core::storage::lock(path.parent().ok_or("缺少配置目录")?, "library.lock")?;
    update_locked(path, change, rows)
}
// 配置 ZIP 在隔离目录准备合并结果，调用方已经锁住正式连接库。
pub(crate) fn update_locked(path: &Path, change: Change, rows: Vec<Value>) -> Result<Report> {
    let mut items = load(path)?;
    let mut skipped = 0;
    let before = items.len();
    let editing = matches!(change, Change::Edit { .. });
    let mut used = items.iter().filter_map(|p| p.id).collect();
    match change {
        Change::List => {}
        Change::Add { mut profile } => {
            profile.id = Some(assign_id(&mut used, None)?);
            if !profile.valid() {
                return Err("请检查配置名称和连接参数".into());
            }
            if items.iter().any(|p| p.label == profile.label) {
                return Err("配置名称已存在".into());
            }
            items.push(profile)
        }
        Change::Edit {
            original,
            mut profile,
        } => {
            if !profile.valid() {
                return Err("请检查配置名称和连接参数".into());
            }
            if original != profile.label && items.iter().any(|p| p.label == profile.label) {
                return Err("配置名称已存在".into());
            }
            let old = items
                .iter_mut()
                .find(|p| p.label == original)
                .ok_or("原配置已删除")?;
            profile.id = match old.id {
                Some(id) => Some(id),
                None => Some(assign_id(&mut used, None)?),
            };
            *old = profile;
        }
        Change::Delete { label } => items.retain(|p| p.label != label),
        Change::Import | Change::Local => {
            let mut names: std::collections::HashSet<_> =
                items.iter().map(|p| p.label.clone()).collect();
            for row in rows {
                if let Some(mut p) =
                    legacy(&row).filter(|p| p.valid() && names.insert(p.label.clone()))
                {
                    p.id = Some(assign_id(&mut used, p.id)?);
                    items.push(p)
                } else {
                    skipped += 1
                }
            }
        }
    }
    if editing || items.len() != before {
        save(path, &items)?
    }
    Ok(Report {
        added: items.len().saturating_sub(before),
        items,
        skipped,
    })
}

pub(crate) fn directory(app: &AppHandle) -> Result<PathBuf> {
    if measure_idle() {
        return Err("测量时禁用配置".into());
    }
    Ok(if is_smoke() {
        PathBuf::from(std::env::var_os("SCX_LAB_TEMP").ok_or("缺少测试目录")?)
    } else {
        if let Some(dir) = &crate::startup::options().dir {
            std::fs::create_dir_all(dir).map_err(err)?;
            return Ok(dir.clone());
        }
        app.path().app_config_dir().map_err(err)?
    })
}

#[tauri::command]
pub async fn profiles(app: AppHandle, change: Change) -> Result<Report> {
    tauri::async_runtime::spawn_blocking(move || {
        let dir = directory(&app)?;
        let rows = if matches!(change, Change::Import) {
            let path = if is_smoke() {
                dir.join("fixture.zip")
            } else {
                app.dialog()
                    .file()
                    .add_filter("连接配置", &["json", "zip"])
                    .blocking_pick_file()
                    .ok_or("已取消导入")?
                    .into_path()
                    .map_err(err)?
            };
            import(&path, "connections")?
        } else if matches!(change, Change::Local) {
            local_rows(
                &crate::desktop_ui::legacy_dir(&app)?,
                "connections.json",
                "connections",
            )?
        } else {
            vec![]
        };
        update(&dir.join("profiles.json"), change, rows)
    })
    .await
    .map_err(err)?
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn migrate_filter_and_reload() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("profiles.json");
        let row = json!({"id":737,"connectionType":"ssh","name":"主机","host":"localhost","username":"user","port":22,"password":"secret","privateKeyPath":"secret","passphrase":"secret"});
        let report=update(&path,Change::Import,vec![row.clone(),row,json!({"id":737,"connectionType":"com","comName":"p","baudRate":9600,"name":"设备","dataBits":7}),json!({"connectionType":"ftp"})]).unwrap();
        assert_eq!((report.added, report.skipped), (2, 2));
        assert_eq!(report.items[0].id, Some(737));
        assert_ne!(report.items[1].id, Some(737));
        assert!(report.items[1].id.is_some());
        assert!(!fs::read_to_string(&path).unwrap().contains("secret"));
        assert_eq!(load(&path).unwrap()[0].label, "主机");
    }
    #[test]
    fn ftp_profile_excludes_secrets() {
        let row = json!({"connectionType":"ftp","ftpMode":"server","name":"ftp","host":"localhost","port":2121,"username":"u","password":"secret","ftpDirectory":"private","ftpPermissions":["get"]});
        let data = serde_json::to_value(legacy(&row).unwrap()).unwrap();
        assert_eq!(data["endpoint"]["ftpMode"], "server");
        assert_eq!(data["endpoint"]["permissions"], json!(["get"]));
        assert!(!data.to_string().contains("secret"));
        assert!(!data.to_string().contains("private"));
        let mut no_host = row;
        no_host.as_object_mut().unwrap().remove("host");
        let local = serde_json::to_value(legacy(&no_host).unwrap()).unwrap();
        assert_eq!(local["endpoint"]["host"], "127.0.0.1");
        no_host["ftpMode"] = json!("client");
        assert!(legacy(&no_host).is_none());
    }
    #[test]
    fn telnet_preserves_encoding_and_discards_credentials() {
        let endpoint = json!({"kind":"telnet","host":"localhost","port":23});
        let old: Endpoint = serde_json::from_value(endpoint).unwrap();
        assert_eq!(serde_json::to_value(old).unwrap()["encoding"], "utf8");
        let mut row = json!({"connectionType":"telnet","host":"localhost","port":23,
            "name":"本地","encoding":"GBK","password":"private"});
        let profile = legacy(&row).unwrap();
        assert!(profile.valid());
        let saved = serde_json::to_value(profile).unwrap();
        assert_eq!(saved["endpoint"]["encoding"], "gbk");
        assert!(!saved.to_string().contains("private"));
        row["encoding"] = json!("invalid");
        assert!(!legacy(&row).unwrap().valid());
    }

    #[test]
    fn edit_preserves_order_and_rejects_collisions() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("profiles.json");
        let profile = |s: &str| Profile {
            id: None,
            label: s.into(),
            history: Some(0),
            endpoint: Endpoint::Loop,
        };
        for name in ["A", "B"] {
            update(
                &path,
                Change::Add {
                    profile: profile(name),
                },
                vec![],
            )
            .unwrap();
        }
        let before = load(&path).unwrap()[0].id;
        let rename = |name| {
            update(
                &path,
                Change::Edit {
                    original: "A".into(),
                    profile: profile(name),
                },
                vec![],
            )
        };
        assert!(rename("B").is_err());
        assert_eq!(rename("C").unwrap().items[0].label, "C");
        assert!(rename("D").is_err());
        assert!(before.is_some());
        assert_eq!(load(&path).unwrap()[0].id, before);
        assert_eq!(load(&path).unwrap()[1].label, "B");
    }
    #[test]
    fn corrupt_store_is_preserved() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("profiles.json");
        fs::write(&path, "bad").unwrap();
        assert!(update(&path, Change::Delete { label: "x".into() }, vec![]).is_err());
        assert_eq!(fs::read_to_string(path).unwrap(), "bad");
        assert!(bounded(std::io::repeat(0)).is_err());
    }
}
