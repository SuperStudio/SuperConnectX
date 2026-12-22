//! 复用原版字段名。只允许写入应用配置目录，损坏的文件不自动覆盖。
use crate::{desktop_ui, err, profiles};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    fs,
    path::Path,
    sync::atomic::{AtomicBool, Ordering},
};
pub(crate) static LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
pub static CONFIRM_CLOSE: AtomicBool = AtomicBool::new(true);
fn month() -> u32 {
    30
}
pub fn check_file(path: &Path) -> Result<(), String> {
    update(path, None, None).map(|_| ())
}
fn notice_position() -> String {
    "corner".into()
}
fn system_notices() -> String {
    "off".into()
}
fn notice_duration() -> u32 {
    3000
}
fn history_limit() -> u32 {
    10
}
fn split_limit() -> u32 {
    20
}
fn flush_interval() -> u32 {
    10000
}
fn tx_prefix() -> String {
    "SEND>>>>>>>>>>>>>".into()
}
// 仅用于旧配置缺失字段或导入缺项；已有设置中的 -1/0/1000/3000/10000 始终按用户值保留。
fn default_history_tier() -> i32 {
    3_000
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Channels {
    app: bool,
    system: bool,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Settings {
    language: String,
    #[serde(default)]
    minimize_to_tray: bool,
    #[serde(default)]
    prevent_sleep: bool,
    #[serde(default)]
    log_path: String,
    #[serde(default)]
    max_log_age_days: u32,
    #[serde(default)]
    max_log_count: u32,
    #[serde(default)]
    export_time_range: u32,
    #[serde(default = "default_true")]
    auto_backup: bool,
    #[serde(default = "month")]
    backup_interval: u32,
    #[serde(default = "default_true")]
    auto_check_update: bool,
    #[serde(default = "default_history_tier")]
    terminal_history_lines: i32,
    #[serde(default = "crate::journal::default_display")]
    max_display_text: u32,
    #[serde(default)]
    auto_scroll_toast: bool,
    #[serde(default = "notice_duration")]
    notification_duration: u32,
    #[serde(default = "notice_position")]
    notification_position: String,
    // 升级只继承原有应用内时长，旧配置不能自动开启系统横幅。
    #[serde(default = "system_notices")]
    system_notifications: String,
    #[serde(default)]
    notice_channels: std::collections::BTreeMap<String, Channels>,
    #[serde(default = "default_true")]
    notify_clear: bool,
    #[serde(default = "default_true")]
    notify_disconnect: bool,
    #[serde(default = "default_true")]
    notify_reconnect: bool,
    #[serde(default)]
    syntax_rule_groups: Vec<crate::syntax::Group>,
    #[serde(default = "crate::journal::default_template")]
    log_file_name: String,
    auto_scroll_on_focus: bool,
    auto_scroll_after_send: bool,
    clear_input_after_send: bool,
    #[serde(default = "default_true")]
    confirm_close_with_active_connections: bool,
    #[serde(default = "default_true")]
    show_command_history: bool,
    #[serde(default = "history_limit")]
    command_history_max_count: u32,
    #[serde(default = "default_true")]
    auto_scroll_on_wheel: bool,
    #[serde(default = "default_true")]
    enable_log_storage: bool,
    #[serde(default = "default_true")]
    log_split: bool,
    #[serde(default = "split_limit")]
    log_split_size: u32,
    #[serde(default = "flush_interval")]
    log_write_interval: u32,
    #[serde(default = "tx_prefix")]
    send_display_text: String,
    #[serde(default)]
    recv_display_text: String,
    supported_baud_rates: Vec<u32>,
    visible_port_types: Vec<String>,
    show_port_type: bool,
    show_serial_port_friendly_name: bool,
    show_serial_port_details: bool,
}
// 兼容上一版已经写入的设置。
fn default_true() -> bool {
    true
}
impl Settings {
    fn validate(&self) -> Result<(), String> {
        if !matches!(self.language.as_str(), "zh-CN" | "en-US")
            || !matches!(self.terminal_history_lines, -1 | 0 | 1000 | 3000 | 10000)
            || self.max_log_age_days > 365
            || self.max_log_count > 500
            || self.export_time_range > 168
            || !(1..=365).contains(&self.backup_interval)
            || (!self.log_path.is_empty() && !Path::new(&self.log_path).is_absolute())
            || !(1..=100).contains(&self.max_display_text)
            || self.notice_channels.keys().any(|key| {
                !matches!(
                    key.as_str(),
                    "connected"
                        | "manualDisconnect"
                        | "connectFailed"
                        | "disconnect"
                        | "reconnect"
                        | "retryFailed"
                        | "sendFailed"
                        | "cleared"
                        | "scroll"
                        | "rotated"
                        | "saved"
                        | "logFailed"
                        | "transfer"
                        | "transferFailed"
                        | "config"
                        | "configFailed"
                )
            })
            || self.notification_duration > 60_000
            || !self.notification_duration.is_multiple_of(1000)
            || !matches!(
                self.notification_position.as_str(),
                "corner" | "island" | "off"
            )
            || !matches!(
                self.system_notifications.as_str(),
                "off" | "background" | "always"
            )
            || !crate::syntax::valid(&self.syntax_rule_groups)
            || self.log_file_name.len() > 256
            || !(1..=1000).contains(&self.command_history_max_count)
            || !(1..=100).contains(&self.log_split_size)
            || self.log_write_interval > 10000
            || [&self.send_display_text, &self.recv_display_text]
                .iter()
                .any(|text| text.len() > 256 || text.chars().any(char::is_control))
            || self.supported_baud_rates.is_empty()
            || self.supported_baud_rates.contains(&0)
            || self
                .visible_port_types
                .iter()
                .any(|t| !matches!(t.as_str(), "usb" | "bluetooth" | "virtual" | "none"))
        {
            return Err("设置中的语言、通知、显示范围、日志模板、高亮规则或串口参数无效".into());
        }
        Ok(())
    }
}
// 仅补新版未保存的字段。逐项校验，旧版单个无效值不能让其余开关（尤其是关闭记录）失效。
pub(crate) fn inherit(mut base: Value, current: &Value, legacy: &Value) -> Value {
    let keys = [
        "autoBackup",
        "backupInterval",
        "exportTimeRange",
        "preventSleep",
        "minimizeToTray",
        "maxLogAgeDays",
        "maxLogCount",
        "maxDisplayText",
        "autoScrollToast",
        "notificationDuration",
        "syntaxRuleGroups",
        "logFileName",
        "enableLogStorage",
        "logSplit",
        "logSplitSize",
        "logWriteInterval",
        "showCommandHistory",
        "commandHistoryMaxCount",
        "sendDisplayText",
        "recvDisplayText",
        "autoScrollOnFocus",
        "autoScrollAfterSend",
        "autoScrollOnWheel",
        "clearInputAfterSend",
        "confirmCloseWithActiveConnections",
        "autoCheckUpdate",
        "language",
        "supportedBaudRates",
        "visiblePortTypes",
        "showPortType",
        "showSerialPortFriendlyName",
        "showSerialPortDetails",
    ];
    for key in keys {
        if current.get(key).is_some() {
            continue;
        }
        let old = if key == "logSplit" && legacy["logSplitSize"] == 0 {
            Value::Bool(false)
        } else if let Some(item) = legacy.get(key) {
            item.clone()
        } else {
            continue;
        };
        let previous = std::mem::replace(&mut base[key], old);
        if !serde_json::from_value::<Settings>(base.clone()).is_ok_and(|v| v.validate().is_ok()) {
            base[key] = previous;
        }
    }
    base
}
fn update(
    path: &Path,
    value: Option<Settings>,
    migration: Option<(Settings, Value)>,
) -> Result<Option<Settings>, String> {
    let mut raw: Option<Value> = match fs::read(path) {
        Ok(bytes) => Some(serde_json::from_slice(&bytes).map_err(err)?),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
        Err(e) => return Err(err(e)),
    };
    // 标记只在配置文件内使用。删除自定义值后，升级或清空 WebView 缓存都不会再次导入。
    let imported = raw
        .as_mut()
        .and_then(Value::as_object_mut)
        .and_then(|row| row.remove("baudRatesMigrated"))
        == Some(Value::Bool(true));
    let current = raw
        .as_ref()
        .map(|v| serde_json::from_value::<Settings>(v.clone()).map_err(err))
        .transpose()?;
    if let Some(old) = &current {
        old.validate()?;
    }
    if let Some(mut next) = value {
        next.validate()?;
        if !next.log_path.is_empty() && current.as_ref().is_none_or(|c| c.log_path != next.log_path)
        {
            tempfile::NamedTempFile::new_in(&next.log_path)
                .map_err(|e| format!("日志目录不可写：{e}"))?;
        }
        next.supported_baud_rates.sort_unstable();
        next.supported_baud_rates.dedup();
        let mut stored = serde_json::to_value(&next).map_err(err)?;
        stored["baudRatesMigrated"] = Value::Bool(true);
        profiles::save(path, &stored)?;
        return Ok(Some(next));
    }
    if let Some((defaults, legacy)) = migration {
        let base = serde_json::to_value(current.as_ref().unwrap_or(&defaults)).map_err(err)?;
        let data = inherit(base, &raw.unwrap_or_default(), &legacy);
        let mut settings: Settings = serde_json::from_value(data).map_err(err)?;
        // 预览版可能已经写过默认列表。合并旧版额外速率，保留用户主动删除的标准项。
        if !imported {
            for key in ["supportedBaudRates", "baudRates"] {
                for n in legacy[key]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(Value::as_u64)
                {
                    if let Ok(rate) = u32::try_from(n) {
                        if rate > 0 && !defaults.supported_baud_rates.contains(&rate) {
                            settings.supported_baud_rates.push(rate);
                        }
                    }
                }
            }
        }
        settings.supported_baud_rates.sort_unstable();
        settings.supported_baud_rates.dedup();
        settings.validate()?;
        return Ok(Some(settings));
    }
    Ok(current)
}
#[tauri::command]
pub async fn desktop_settings(
    app: tauri::AppHandle,
    value: Option<Settings>,
    defaults: Option<Settings>,
) -> Result<Option<Settings>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let _settings = LOCK.lock().map_err(err)?;
        let mut source = None;
        let migration = defaults.and_then(|base| {
            if crate::is_smoke() || crate::measure_idle() || value.is_some() {
                return None;
            }
            let dir = desktop_ui::legacy_dir(&app).ok()?;
            let mut legacy = desktop_ui::read(&dir, "settings.json")
                .filter(Value::is_object)
                .unwrap_or_else(|| serde_json::json!({}));
            if let Some(ports) = desktop_ui::read(&dir, "com-settings.json") {
                legacy["baudRates"] = ports["baudRates"].clone();
            }
            source = Some(dir);
            Some((base, legacy))
        });
        let path = profiles::directory(&app)?.join("settings.json");
        let stored = if let Some(next) = value {
            let old = update(&path, None, None)?;
            let previous = old
                .as_ref()
                .map_or((false, false), |v| (v.minimize_to_tray, v.prevent_sleep));
            // 系统拒绝唤醒锁或目录不可写时，回到原设置。不能把失败选项写成已生效。
            let result = crate::system::apply(&app, next.minimize_to_tray, next.prevent_sleep)
                .and_then(|_| update(&path, Some(next), None));
            if result.is_err() {
                let _ = crate::system::apply(&app, previous.0, previous.1);
            }
            result?
        } else {
            let stored = update(&path, None, migration)?;
            if let Some(v) = &stored {
                if let Some(dir) = source {
                    if let Err(reason) = crate::migration::first_start(&profiles::directory(&app)?, &dir, v) {
                        use tauri_plugin_dialog::DialogExt;
                        app.dialog().message(format!("旧版自动迁移失败，原文件已保留。请检查后从文件菜单手动导入。{reason}")).show(|_| {});
                    }
                }
                if let Err(reason) = crate::system::apply(&app, v.minimize_to_tray, v.prevent_sleep)
                {
                    use tauri_plugin_dialog::DialogExt;
                    app.dialog()
                        .message(format!("系统设置未能生效，请检查托盘和休眠设置。{reason}"))
                        .show(|_| {});
                }
            }
            stored
        };
        CONFIRM_CLOSE.store(
            stored
                .as_ref()
                .is_none_or(|v| v.confirm_close_with_active_connections),
            Ordering::Relaxed,
        );
        Ok(stored)
    })
    .await
    .map_err(err)?
}

// 两端只共享设备参数，界面偏好和密码不会出现在共享文件中。
#[tauri::command]
pub async fn serial_preferences(
    app: tauri::AppHandle,
    rows: scx_core::preferences::Rows,
    initial: bool,
) -> Result<scx_core::preferences::Rows, String> {
    tauri::async_runtime::spawn_blocking(move || {
        scx_core::preferences::merge(&profiles::directory(&app)?, rows, initial)
    })
    .await
    .map_err(err)?
}
#[test]
fn damaged_settings_are_preserved() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("settings.json");
    assert!(update(&path, None, None).unwrap().is_none());
    fs::write(&path, b"{").unwrap();
    assert!(update(&path, None, None).is_err());
    assert_eq!(fs::read(path).unwrap(), b"{");
}

#[test]
fn inherit_only_valid_missing_fields_without_rewriting_settings() {
    use serde_json::json;
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("settings.json");
    let previous = json!({"language":"zh-CN","terminalHistoryLines":1000,
        "autoScrollOnFocus":true,"autoScrollAfterSend":false,"clearInputAfterSend":false,
        "supportedBaudRates":[9600],"visiblePortTypes":["usb"],"showPortType":true,
        "showSerialPortFriendlyName":true,"showSerialPortDetails":false});
    let old = json!({"enableLogStorage":false,"showCommandHistory":false,"logSplitSize":0,
        "commandHistoryMaxCount":1001,"clearInputAfterSend":true,"token":"private"});
    fs::write(&path, previous.to_string()).unwrap();
    let base = serde_json::from_value(previous.clone()).unwrap();
    let inherited = update(&path, None, Some((base, old))).unwrap().unwrap();
    assert!(
        !inherited.enable_log_storage && !inherited.show_command_history && !inherited.log_split
    );
    assert_eq!(inherited.command_history_max_count, 10);
    let base = serde_json::from_value(previous.clone()).unwrap();
    let max = update(
        &path,
        None,
        Some((base, json!({"commandHistoryMaxCount":1000}))),
    )
    .unwrap()
    .unwrap();
    assert_eq!(max.command_history_max_count, 1000);
    assert!(!inherited.clear_input_after_send);
    assert!(!serde_json::to_string(&inherited)
        .unwrap()
        .contains("private"));
    assert_eq!(fs::read_to_string(&path).unwrap(), previous.to_string());
}

#[test]
fn custom_rates_survive_upgrade_but_not_explicit_deletion() {
    use serde_json::json;
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("settings.json");
    let defaults = json!({"language":"zh-CN","terminalHistoryLines":1000,
        "autoScrollOnFocus":true,"autoScrollAfterSend":false,"clearInputAfterSend":false,
        "supportedBaudRates":[9600,115200],"visiblePortTypes":["usb"],"showPortType":true,
        "showSerialPortFriendlyName":true,"showSerialPortDetails":false});
    let mut preview = defaults.clone();
    preview["supportedBaudRates"] = json!([115200]);
    fs::write(&path, preview.to_string()).unwrap();
    let load = || {
        let old = json!({"supportedBaudRates":[9600,3000000,0,9999999999_u64],
            "baudRates":[250000,3000000,-42,1.5]});
        update(
            &path,
            None,
            Some((serde_json::from_value(defaults.clone()).unwrap(), old)),
        )
        .unwrap()
        .unwrap()
    };
    let mut next = load();
    assert_eq!(next.supported_baud_rates, [115200, 250000, 3000000]);
    next.supported_baud_rates = vec![250000, 115200, 115200];
    update(&path, Some(next), None).unwrap();
    assert_eq!(load().supported_baud_rates, [115200, 250000]);
}

#[test]
fn missing_history_uses_default_tier_and_explicit_tiers_survive_upgrade() {
    use serde_json::json;
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("settings.json");
    let base = json!({
        "language": "zh-CN",
        "autoScrollOnFocus": true,
        "autoScrollAfterSend": false,
        "clearInputAfterSend": false,
        "supportedBaudRates": [9600],
        "visiblePortTypes": ["usb"],
        "showPortType": true,
        "showSerialPortFriendlyName": true,
        "showSerialPortDetails": false
    });
    // 缺失字段（旧配置或裁剪后的导入包）使用新安装默认的 3,000 行档位。
    let defaults: Settings = serde_json::from_value(base.clone()).unwrap();
    assert_eq!(defaults.terminal_history_lines, 3_000);
    assert!(defaults.validate().is_ok());
    // 已保存的自动档和固定档位都是用户选择，升级时不能因为新默认值被改写。
    for tier in [-1, 0, 1000, 3000, 10000] {
        let mut saved = base.clone();
        saved["terminalHistoryLines"] = json!(tier);
        fs::write(&path, saved.to_string()).unwrap();
        let previous: Settings = serde_json::from_value(saved).unwrap();
        assert_eq!(previous.terminal_history_lines, tier);
        let loaded = update(
            &path,
            None,
            Some((serde_json::from_value(base.clone()).unwrap(), json!({}))),
        )
        .unwrap()
        .unwrap();
        assert_eq!(loaded.terminal_history_lines, tier);
    }
    // 自定义仍受档位白名单保护，防止设置页输入异常值。
    let mut invalid = base.clone();
    invalid["terminalHistoryLines"] = json!(500);
    assert!(serde_json::from_value::<Settings>(invalid)
        .unwrap()
        .validate()
        .is_err());
}

#[test]
fn notification_settings_preserve_legacy_and_reject_invalid_values() {
    use serde_json::json;
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("settings.json");
    let legacy = json!({"language":"zh-CN","notificationDuration":0,
        "autoScrollOnFocus":true,"autoScrollAfterSend":false,"clearInputAfterSend":false,
        "supportedBaudRates":[9600],"visiblePortTypes":["usb"],"showPortType":true,
        "showSerialPortFriendlyName":true,"showSerialPortDetails":false});
    fs::write(&path, legacy.to_string()).unwrap();
    let mut value = update(&path, None, None).unwrap().unwrap();
    assert_eq!(value.notification_position, "corner");
    assert_eq!(value.notification_duration, 0);
    assert_eq!(value.system_notifications, "off");
    assert!(value.notify_clear && value.notify_disconnect && value.notify_reconnect);
    value.notification_duration = 60_000;
    value.notification_position = "island".into();
    value.system_notifications = "background".into();
    assert!(value.notice_channels.is_empty());
    value.notice_channels.insert(
        "cleared".into(),
        Channels {
            app: false,
            system: true,
        },
    );
    value.notify_clear = false;
    value.notify_disconnect = false;
    update(&path, Some(value), None).unwrap();
    let saved = fs::read(&path).unwrap();
    let mut loaded = update(&path, None, None).unwrap().unwrap();
    assert_eq!(loaded.notification_duration, 60_000);
    assert_eq!(loaded.notification_position, "island");
    assert_eq!(loaded.system_notifications, "background");
    assert!(!loaded.notify_clear && !loaded.notify_disconnect && loaded.notify_reconnect);
    let channel = &loaded.notice_channels["cleared"];
    assert!(!channel.app && channel.system);
    loaded.notice_channels.insert(
        "unknown".into(),
        Channels {
            app: true,
            system: false,
        },
    );
    assert!(loaded.validate().is_err());
    loaded.notice_channels.remove("unknown");
    for ms in [1, 1_500, 61_000] {
        loaded.notification_duration = ms;
        assert!(loaded.validate().is_err());
    }
    loaded.notification_duration = 7_000;
    loaded.notification_position = "off".into();
    loaded.system_notifications = "always".into();
    loaded.validate().unwrap();
    loaded.notification_position = "invalid".into();
    assert!(loaded.validate().is_err());
    loaded.notification_position = "corner".into();
    loaded.system_notifications = "invalid".into();
    assert!(update(&path, Some(loaded), None).is_err());
    assert_eq!(fs::read(&path).unwrap(), saved);
}
