//! maintenance Tauri 命令入口：文件选择、全局互斥、导入/恢复加锁与动作分发。
use super::Result;
use super::{
    backup::{list, next_date, snapshot},
    cleanup::cleanup,
    config::read,
    restore::restore,
};
use crate::{err, profiles::directory, sessions::Sessions};
use serde_json::{json, Value};
use std::sync::Mutex;
use tauri::{AppHandle, Manager};
use tauri_plugin_dialog::DialogExt;

static TASK: Mutex<()> = Mutex::new(());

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
                let imported = super::restore::apply_data(&dir, &data, &ui, &s)?;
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
                super::restore::apply_data(&dir, &data, &ui, &s)?;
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
                    && next_date(&dir, every)? <= chrono::Local::now().date_naive()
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
