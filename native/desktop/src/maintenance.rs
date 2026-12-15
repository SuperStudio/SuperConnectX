//! 只操作由应用登记的分卷和固定文件名的快照。清理不跟随链接，不扫描用户的其他日志。
use crate::{
    err,
    profiles::{bounded, directory, save},
    sessions::Sessions,
};
use chrono::{Days, Local, NaiveDate};
use serde_json::{json, Value};
use std::{
    fs::{self, File},
    path::{Path, PathBuf},
    sync::Mutex,
    time::SystemTime,
};
use tauri::{AppHandle, Manager};
use tauri_plugin_dialog::DialogExt;
type Result<T> = std::result::Result<T, String>;
static TASK: Mutex<()> = Mutex::new(());
static CATALOG: Mutex<()> = Mutex::new(());
const CONFIG: [&str; 4] = [
    "settings.json",
    "profiles.json",
    "commands.json",
    "serial-preferences.json",
];

fn read(path: &Path) -> Result<Value> {
    if !path.symlink_metadata().map_err(err)?.is_file() {
        return Err("只接受普通配置文件".into());
    }
    serde_json::from_slice(&bounded(File::open(path).map_err(err)?)?).map_err(err)
}
pub fn logs(dir: &Path) -> Result<PathBuf> {
    let path = dir.join("settings.json");
    if path.exists() {
        let value = read(&path)?;
        if let Some(s) = value["logPath"].as_str().filter(|s| !s.is_empty()) {
            let dest = PathBuf::from(s);
            if !dest.is_absolute() || !dest.is_dir() {
                return Err("日志目录不可用，请重新选择".into());
            }
            return Ok(dest);
        }
    }
    Ok(dir.join("logs"))
}

fn catalog(dir: &Path) -> Result<Vec<PathBuf>> {
    let file = dir.join("journal-files.json");
    if !file.exists() {
        return Ok(vec![]);
    }
    serde_json::from_value(read(&file)?).map_err(err)
}
pub fn register(dir: &Path, path: &Path) -> Result<()> {
    let _guard = CATALOG.lock().map_err(err)?;
    let mut list = catalog(dir)?;
    list.push(path.to_owned());
    save(&dir.join("journal-files.json"), &list)
}

fn cleanup(dir: &Path, sessions: &Sessions, days: u64, count: usize) -> Result<Value> {
    // 先限定本轮可清理的文件，再取活动会话快照。期间新增的分卷留到下一轮，
    // 且读取会话时不能持有目录锁，否则会与分卷线程互锁。
    let initial = catalog(dir)?
        .into_iter()
        .collect::<std::collections::HashSet<_>>();
    let protected = crate::sessions::protected_files(sessions)?;
    let _guard = CATALOG.lock().map_err(err)?;
    let root = logs(dir)?;
    let mut keep = vec![];
    let mut candidates = vec![];
    for p in catalog(dir)? {
        if !p.try_exists().map_err(err)? {
            continue;
        }
        if !initial.contains(&p)
            || p.parent() != Some(&root)
            || !p
                .file_name()
                .and_then(|s| s.to_str())
                .is_some_and(|s| s.starts_with("SCX-") && s.ends_with(".log"))
            || !p.symlink_metadata().map_err(err)?.is_file()
            || protected.contains(&p)
        {
            keep.push(p);
            continue;
        }
        candidates.push((p.metadata().map_err(err)?.modified().map_err(err)?, p));
    }
    candidates.sort_by_key(|a| std::cmp::Reverse(a.0));
    let (mut deleted, mut failed) = (0, 0);
    for (i, (time, p)) in candidates.into_iter().enumerate() {
        let age = SystemTime::now().duration_since(time).unwrap_or_default();
        if (days > 0 && age.as_secs() >= days * 86400) || (count > 0 && i >= count) {
            match fs::remove_file(&p) {
                Ok(()) => {
                    deleted += 1;
                    continue;
                }
                Err(_) => failed += 1,
            }
        }
        keep.push(p);
    }
    save(&dir.join("journal-files.json"), &keep)?;
    Ok(json!({"success":failed==0,"deletedCount":deleted,"failedCount":failed}))
}

fn list(dir: &Path) -> Result<Vec<Value>> {
    let root = dir.join("backups");
    if !root.exists() {
        return Ok(vec![]);
    }
    let mut items = vec![];
    for entry in fs::read_dir(root).map_err(err)? {
        let entry = entry.map_err(err)?;
        let path = entry.path();
        if !entry.file_type().map_err(err)?.is_file()
            || path.extension().is_none_or(|s| s != "json")
        {
            continue;
        }
        let Some(date) = path.file_stem().and_then(|s| s.to_str()) else {
            continue;
        };
        if chrono::NaiveDateTime::parse_from_str(date, "%Y-%m-%d_%H-%M-%S-%f").is_ok() {
            items.push(json!({"date":date,"size":entry.metadata().map_err(err)?.len()}))
        }
    }
    items.sort_by(|a, b| b["date"].as_str().cmp(&a["date"].as_str()));
    Ok(items)
}
fn next_date(dir: &Path, interval: u64) -> Result<NaiveDate> {
    let items = list(dir)?;
    let today = Local::now().date_naive();
    let Some(date) = items.first().and_then(|v| v["date"].as_str()) else {
        return Ok(today);
    };
    let last = NaiveDate::parse_from_str(&date[..10], "%Y-%m-%d").map_err(err)?;
    Ok(last
        .checked_add_days(Days::new(interval))
        .ok_or("备份日期无效")?
        .max(today))
}
// 每个配置文件仍受原有 2 MiB 上限约束。集合还包含 WebView 的快捷键和发送历史。
const SNAPSHOT_LIMIT: u64 = 16 * 1024 * 1024;
fn read_snapshot(path: &Path) -> Result<Value> {
    use std::io::Read;
    let meta = path.symlink_metadata().map_err(err)?;
    if !meta.is_file() || meta.len() > SNAPSHOT_LIMIT {
        return Err("备份文件无效或过大".into());
    }
    serde_json::from_reader(File::open(path).map_err(err)?.take(SNAPSHOT_LIMIT)).map_err(err)
}
fn check_ui(value: &Value) -> Result<()> {
    if value.is_null() {
        return Ok(());
    }
    for (key, rows) in value.as_object().ok_or("无效的界面配置")? {
        if key == "scx.logFilter" {
            if !rows.as_object().is_some_and(|fields| {
                fields.iter().all(|(name, value)| match name.as_str() {
                    "pattern" => value.as_str().is_some_and(|p| p.len() <= 8192),
                    "panelWidth" => value.is_number(),
                    _ => false,
                })
            }) {
                return Err("日志筛选配置无效".into());
            }
            continue;
        }
        if key == "scx.serial" {
            let ports = rows.as_object().ok_or("无效的串口界面偏好")?;
            for (port, row) in ports {
                if port.is_empty()
                    || port.len() > 512
                    || port.chars().any(char::is_control)
                    || !row.as_object().is_some_and(|p| {
                        p.iter().all(|(key, value)| {
                            !matches!(
                                key.as_str(),
                                "__proto__"
                                    | "constructor"
                                    | "prototype"
                                    | "password"
                                    | "token"
                                    | "privateKey"
                                    | "passphrase"
                            ) && !value.is_array()
                                && !value.is_object()
                        })
                    })
                {
                    return Err("串口界面偏好格式无效".into());
                }
            }
            continue;
        }
        let items = rows.as_array().ok_or("无效的历史记录")?;
        let valid = match key.as_str() {
            "scx.shortcuts" => items.iter().all(|row| {
                row["action"].is_string()
                    && row["keys"]
                        .as_array()
                        .is_some_and(|keys| keys.iter().all(Value::is_string))
            }),
            "scx.sent.loop" | "scx.sent.tcp" | "scx.sent.udp" | "scx.sent.serial" => {
                items.len() <= 1000 && items.iter().all(Value::is_string)
            }
            _ => false,
        };
        if !valid {
            return Err("无效的快捷键或历史记录".into());
        }
    }
    Ok(())
}
fn snapshot(dir: &Path, ui: &Value, defaults: &Value) -> Result<String> {
    // 首次备份时尚未写入的配置也必须可恢复，不能让后来导入的数据残留。
    let mut data = json!({"profiles.json":[],"commands.json":{"groups":[],"commands":[]},"serial-preferences.json":{"version":1,"ports":{}}});
    if !defaults.is_null() {
        data["settings.json"] = defaults.clone();
    }
    for file in CONFIG {
        let path = dir.join(file);
        if path.exists() {
            let mut value = read(&path)?;
            if file == "profiles.json" {
                for profile in value.as_array_mut().ok_or("连接格式无效")? {
                    if let Some(endpoint) = profile["endpoint"].as_object_mut() {
                        for key in [
                            "password",
                            "passphrase",
                            "privateKey",
                            "privateKeyPath",
                            "token",
                        ] {
                            if endpoint.contains_key(key) {
                                endpoint.insert(key.into(), json!(""));
                            }
                        }
                    }
                }
            }
            data[file] = value;
        }
    }
    check_ui(ui)?;
    if !ui.is_null() {
        data["ui"] = ui.clone();
    }
    let date = Local::now().format("%Y-%m-%d_%H-%M-%S-%f").to_string();
    let root = dir.join("backups");
    fs::create_dir_all(&root).map_err(err)?;
    let mut temp = tempfile::NamedTempFile::new_in(&root).map_err(err)?;
    serde_json::to_writer(&mut temp, &data).map_err(err)?;
    if temp.as_file().metadata().map_err(err)?.len() > SNAPSHOT_LIMIT {
        return Err("备份超过 16 MiB".into());
    }
    temp.as_file().sync_all().map_err(err)?;
    temp.persist_noclobber(root.join(format!("{date}.json")))
        .map_err(err)?;
    Ok(date)
}

fn restore(dir: &Path, date: &str, ui: &Value, defaults: &Value) -> Result<Value> {
    if !list(dir)?.iter().any(|v| v["date"] == date) {
        return Err("找不到备份".into());
    }
    let data = read_snapshot(&dir.join("backups").join(format!("{date}.json")))?;
    apply_data(dir, &data, ui, defaults)
}
fn apply_data(dir: &Path, data: &Value, ui: &Value, defaults: &Value) -> Result<Value> {
    check_ui(&data["ui"])?;
    // 先用实际存储层校验整批文件，写入前保留一份可恢复快照。
    let stage = tempfile::tempdir_in(dir).map_err(err)?;
    for file in CONFIG {
        if let Some(v) = data.get(file) {
            let target = stage.path().join(file);
            save(&target, v)?;
            match file {
                "commands.json" => serde_json::from_value::<scx_core::commands::Book>(v.clone())
                    .map_err(err)?
                    .validate()?,
                "settings.json" => crate::settings::check_file(&target)?,
                "profiles.json" => {
                    crate::profiles::load(&target)?;
                }
                _ => {
                    scx_core::preferences::load(stage.path())?;
                }
            }
        }
    }
    let previous = snapshot(dir, ui, defaults)?;
    let old = read_snapshot(&dir.join("backups").join(format!("{previous}.json")))?;
    let mut changed = vec![];
    for file in CONFIG {
        if let Some(value) = data.get(file) {
            if let Err(e) = save(&dir.join(file), value) {
                for name in changed {
                    let path = dir.join(name);
                    if let Some(v) = old.get(name) {
                        save(&path, v)?
                    } else {
                        fs::remove_file(path).map_err(err)?
                    }
                }
                return Err(e);
            }
            changed.push(file);
        }
    }
    Ok(data["ui"].clone())
}

#[tauri::command]
pub async fn maintenance(
    app: AppHandle,
    action: String,
    date: Option<String>,
    interval: Option<u64>,
    ui: Option<Value>,
    defaults: Option<crate::settings::Settings>,
    selection: Option<Vec<String>>,
) -> Result<Value> {
    tauri::async_runtime::spawn_blocking(move || {
        let archive = if matches!(
            action.as_str(),
            "exportZip" | "importZip" | "supercom" | "legacyBackup"
        ) {
            if crate::is_smoke() || crate::measure_idle() {
                return Err("自动测试不打开系统文件选择器".into());
            }
            let dialog = app.dialog().file();
            let dialog = if action == "supercom" {
                dialog.add_filter("SuperCom", &["json"])
            } else if action == "legacyBackup" {
                dialog
            } else {
                dialog.add_filter("SuperConnectX", &["zip"])
            };
            let picked = if action == "legacyBackup" {
                dialog.blocking_pick_folder()
            } else if action == "exportZip" {
                dialog
                    .set_file_name("SuperConnectX.zip")
                    .blocking_save_file()
            } else {
                dialog.blocking_pick_file()
            };
            let Some(file) = picked else {
                return Ok(Value::Null);
            };
            Some(file.into_path().map_err(err)?)
        } else {
            None
        };
        let _task = TASK.lock().map_err(err)?;
        let dir = directory(&app)?;
        let sessions = app.state::<Sessions>();
        let ui = ui.unwrap_or_default();
        // 导入期间禁止新连接，避免通过空闲检查后又创建会话，随后刷新导致丢失。
        let importing = matches!(
            action.as_str(),
            "restore" | "importZip" | "supercom" | "legacyBackup"
        );
        let _operation = if importing {
            Some(
                crate::upgrade::ACTIVITY
                    .try_write()
                    .map_err(|_| "正在连接或升级，请稍后导入")?,
            )
        } else {
            None
        };
        if importing
            && app
                .state::<crate::ftp::Client>()
                .try_lock()
                .map_or(true, |f| f.is_some())
        {
            return Err("请先断开 FTP 客户端".into());
        }
        // 与各写入端采用相同的锁，在快照及恢复期间保持四份配置一致。
        let _locks =
            if archive.is_some() || matches!(action.as_str(), "auto" | "restore" | "backup") {
                Some((
                    crate::settings::LOCK.lock().map_err(err)?,
                    crate::profiles::LOCK.lock().map_err(err)?,
                    crate::commands::LOCK.lock().map_err(err)?,
                    scx_core::storage::lock(&dir, "library.lock")?,
                    scx_core::storage::lock(&dir, "serial-preferences.lock")?,
                ))
            } else {
                None
            };
        let config = dir.join("settings.json");
        let s = if config.exists() {
            read(&config)?
        } else {
            // 初次启动和旧版升级可能只有内存中的设置，仍按用户的备份开关调度。
            serde_json::to_value(defaults).map_err(err)?
        };
        if let Some(path) = archive {
            if matches!(action.as_str(), "supercom" | "legacyBackup") {
                if crate::sessions::has_active(&sessions)? {
                    return Err("请先断开活动连接".into());
                }
                let data = crate::legacy_import::convert(
                    &dir,
                    &path,
                    s.clone(),
                    action == "legacyBackup",
                )?;
                let imported = apply_data(&dir, &data, &ui, &s)?;
                return Ok(json!({"success":true,"ui":imported}));
            }
            let selected = selection.ok_or("请选择配置类型")?;
            if action == "exportZip" {
                crate::config_zip::write(&dir, &path, &selected, &s)?;
            } else {
                if crate::sessions::has_active(&sessions)? {
                    return Err("请先断开活动连接".into());
                }
                let data = crate::config_zip::merge(&dir, &path, &selected, s.clone())?;
                apply_data(&dir, &data, &ui, &s)?;
            }
            return Ok(json!({"success":true}));
        }
        let days = s["maxLogAgeDays"].as_u64().unwrap_or(0).min(365);
        let count = s["maxLogCount"].as_u64().unwrap_or(0).min(500) as usize;
        let every = interval
            .or_else(|| s["backupInterval"].as_u64())
            .unwrap_or(30)
            .clamp(1, 365);
        match action.as_str() {
            "folder" => {
                if crate::is_smoke() {
                    return Ok(Value::Null);
                }
                Ok(json!(app
                    .dialog()
                    .file()
                    .blocking_pick_folder()
                    .and_then(|f| f.into_path().ok())))
            }
            "cleanup" => cleanup(&dir, &sessions, days, count),
            "list" => Ok(json!(list(&dir)?)),
            "next" => Ok(json!(next_date(&dir, every)?.to_string())),
            "backup" => Ok(json!({"success":true,"date":snapshot(&dir,&ui,&s)?})),
            "restore" => {
                if crate::sessions::has_active(&sessions)? {
                    return Err("请先断开活动连接".into());
                }
                let restored = restore(&dir, &date.ok_or("未选择备份")?, &ui, &s)?;
                Ok(json!({"success":true,"ui":restored}))
            }
            "auto" => {
                if days > 0 || count > 0 {
                    cleanup(&dir, &sessions, days, count)?;
                }
                if s["autoBackup"] != false
                    && !s.is_null()
                    && next_date(&dir, every)? <= Local::now().date_naive()
                {
                    snapshot(&dir, &ui, &s)?;
                }
                Ok(Value::Null)
            }
            _ => Err("未知维护操作".into()),
        }
    })
    .await
    .map_err(err)?
}

#[test]
fn snapshot_restore_and_private_cleanup() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path();
    let path = dir.join("commands.json");
    save(&path, &json!({"groups":[],"commands":[]})).unwrap();
    let ui = json!({"scx.sent.serial":["AT"],"scx.shortcuts":[{"action":"Tab:newConnection","keys":["Ctrl","N"]}]});
    assert!(snapshot(dir, &json!({"scx.sent.ssh":["secret"]}), &Value::Null).is_err());
    let date = snapshot(dir, &ui, &Value::Null).unwrap();
    assert_eq!(list(dir).unwrap().len(), 1);
    assert!(next_date(dir, 7).unwrap() > Local::now().date_naive());
    save(
        &path,
        &json!({"groups":[{"groupId":1,"name":"later","connectionType":"com"}],"commands":[]}),
    )
    .unwrap();
    assert!(restore(dir, "../outside", &ui, &Value::Null).is_err());
    assert_eq!(restore(dir, &date, &ui, &Value::Null).unwrap(), ui);
    assert_eq!(read(&path).unwrap()["groups"], json!([]));
    let root = logs(dir).unwrap();
    fs::create_dir(&root).unwrap();
    for name in ["SCX-A.log", "SCX-B.log", "SCX-foreign.log"] {
        let p = root.join(name);
        fs::write(&p, b"log").unwrap();
        if name != "SCX-foreign.log" {
            register(dir, &p).unwrap();
        }
    }
    assert_eq!(
        cleanup(dir, &Sessions::default(), 0, 1).unwrap()["deletedCount"],
        1
    );
    assert!(root.join("SCX-foreign.log").exists());
    assert_eq!(
        cleanup(dir, &Sessions::default(), 0, 1).unwrap()["deletedCount"],
        0
    );
}

#[test]
fn retention_keeps_open_logs_and_unregistered_files() {
    let temp = tempfile::tempdir().unwrap();
    let dir = temp.path();
    let root = dir.join("中文日志");
    fs::create_dir(&root).unwrap();
    save(&dir.join("settings.json"), &json!({"logPath":root})).unwrap();
    let state = Sessions::default();
    let protected = crate::journal::SharedFiles::default();
    let old = SystemTime::now() - std::time::Duration::from_secs(10 * 86400);
    for name in ["open", "expired", "foreign", "new"] {
        let path = root.join(format!("SCX-{name}.log"));
        let file = File::create(&path).unwrap();
        if name != "new" {
            file.set_modified(old).unwrap();
        }
        if name != "foreign" {
            register(dir, &path).unwrap();
        }
        if name == "open" {
            protected.lock().unwrap().parts.push(path);
        }
    }
    state.lock().unwrap().files.insert(42, protected);
    #[cfg(unix)]
    {
        let link = root.join("SCX-link.log");
        std::os::unix::fs::symlink(root.join("SCX-foreign.log"), &link).unwrap();
        register(dir, &link).unwrap();
    }
    assert_eq!(cleanup(dir, &state, 0, 0).unwrap()["deletedCount"], 0);
    assert_eq!(cleanup(dir, &state, 7, 1).unwrap()["deletedCount"], 1);
    assert!(!root.join("SCX-expired.log").exists());
    for name in ["open", "foreign", "new"] {
        assert!(root.join(format!("SCX-{name}.log")).exists());
    }
    #[cfg(unix)]
    assert!(root.join("SCX-link.log").is_symlink());
    state.lock().unwrap().files.clear();
    assert_eq!(cleanup(dir, &state, 7, 0).unwrap()["deletedCount"], 1);
}

#[test]
fn invalid_restore_never_replaces_existing_files() {
    let temp = tempfile::tempdir().unwrap();
    let dir = temp.path();
    let path = dir.join("commands.json");
    let before = json!({"groups":[],"commands":[]});
    save(&path, &before).unwrap();
    let date = snapshot(dir, &Value::Null, &Value::Null).unwrap();
    let corrupt = json!({"commands.json":{"groups":false,"commands":[]}, "profiles.json":[]});
    save(&dir.join("backups").join(format!("{date}.json")), &corrupt).unwrap();
    assert!(restore(dir, &date, &Value::Null, &Value::Null).is_err());
    assert_eq!(read(&path).unwrap(), before);
    assert!(!dir.join("profiles.json").exists());
    assert_eq!(list(dir).unwrap().len(), 1);
}

#[test]
fn filter_backup_accepts_only_display_settings() {
    assert!(
        check_ui(&serde_json::json!({"scx.logFilter":{"pattern":"abc","panelWidth":321.5}}))
            .is_ok()
    );
    for invalid in [
        serde_json::json!({"token":"secret"}),
        serde_json::json!({"pattern":false}),
        serde_json::json!({"panelWidth":"abc"}),
    ] {
        assert!(check_ui(&serde_json::json!({"scx.logFilter":invalid})).is_err());
    }
}
