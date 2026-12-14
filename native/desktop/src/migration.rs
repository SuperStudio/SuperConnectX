//! 首次启动只读旧库。按维护工具相同的锁顺序执行，调用方持有设置锁。
use crate::{
    commands::{self, ImportBook},
    err, profiles,
    settings::Settings,
};
use scx_core::commands::Book;
use std::{fs, path::Path};

pub(crate) fn first_start(dir: &Path, old: &Path, settings: &Settings) -> Result<(), String> {
    if !old.is_dir() {
        return Ok(());
    }
    let _profiles = profiles::LOCK.lock().map_err(err)?;
    let _commands = commands::LOCK.lock().map_err(err)?;
    let _library = scx_core::storage::lock(dir, "library.lock")?;
    let _serial = scx_core::storage::lock(dir, "serial-preferences.lock")?;
    let outputs = ["profiles.json", "commands.json", "settings.json"];
    for name in outputs.into_iter().chain(["serial-preferences.json"]) {
        if dir.join(name).try_exists().map_err(err)? {
            return Ok(());
        }
    }
    let stage = tempfile::tempdir_in(dir).map_err(err)?;
    let rows = |file: &str, key: &str| {
        if old.join(file).try_exists().map_err(err)? {
            profiles::local_rows(old, file, key)
        } else {
            Ok(vec![])
        }
    };
    profiles::update_locked(
        &stage.path().join(outputs[0]),
        profiles::Change::Import,
        rows("connections.json", "connections")?,
    )?;
    let mut book = Book::default();
    book.merge_rows(
        rows("cmdGroups.json", "groups")?,
        rows("commands.json", "commands")?,
    )?;
    book.validate()?;
    if !book.groups.is_empty() {
        profiles::save(&stage.path().join(outputs[1]), &book)?;
    }
    let mut value = serde_json::to_value(settings).map_err(err)?;
    value["baudRatesMigrated"] = true.into();
    profiles::save(&stage.path().join(outputs[2]), &value)?;
    // 全部校验完毕才发布，硬链接拒绝替换并发创建的目标。设置文件最后落盘。
    let mut created = Vec::new();
    for name in outputs {
        let from = stage.path().join(name);
        if !from.exists() {
            continue;
        }
        let to = dir.join(name);
        if let Err(e) = fs::hard_link(from, &to) {
            for file in created {
                let _ = fs::remove_file(file);
            }
            return Err(err(e));
        }
        created.push(to);
    }
    Ok(())
}

#[test]
fn first_start_preserves_originals_and_user_edits() {
    let tmp = tempfile::tempdir().unwrap();
    let old = tmp.path().join("old");
    let dir = tmp.path().join("new");
    fs::create_dir(&old).unwrap();
    let settings = serde_json::from_value(
        serde_json::json!({"language":"en-US","terminalHistoryLines":1000,
        "autoScrollOnFocus":true,"autoScrollAfterSend":false,"clearInputAfterSend":false,
        "supportedBaudRates":[9600],"visiblePortTypes":["usb"],"showPortType":true,
        "showSerialPortFriendlyName":true,"showSerialPortDetails":false}),
    )
    .unwrap();
    let row = r#"{"connections":[{"connectionType":"ssh","name":"主机","host":"localhost","username":"user","port":22,"password":"secret","privateKeyPath":"secret"}]}"#;
    fs::write(old.join("connections.json"), row).unwrap();
    fs::write(
        old.join("cmdGroups.json"),
        r#"{"groups":[{"groupId":5,"name":"设备","connectionType":"com"}]}"#,
    )
    .unwrap();
    fs::write(old.join("commands.json"), "{").unwrap();
    assert!(first_start(&dir, &old, &settings).is_err());
    for name in ["settings.json", "profiles.json", "commands.json"] {
        assert!(!dir.join(name).exists());
    }
    fs::write(
        old.join("commands.json"),
        r#"{"commands":[{"groupId":5,"name":"测试","command":"AT","hexMode":false}]}"#,
    )
    .unwrap();
    first_start(&dir, &old, &settings).unwrap();
    assert_eq!(
        fs::read_to_string(old.join("connections.json")).unwrap(),
        row
    );
    assert_eq!(profiles::load(&dir.join("profiles.json")).unwrap().len(), 1);
    assert!(!fs::read_to_string(dir.join("profiles.json"))
        .unwrap()
        .contains("secret"));
    crate::settings::check_file(&dir.join("settings.json")).unwrap();
    let book: Book = serde_json::from_slice(&fs::read(dir.join("commands.json")).unwrap()).unwrap();
    book.validate().unwrap();
    assert_eq!(book.commands.len(), 1);
    fs::write(dir.join("profiles.json"), "[]").unwrap();
    fs::remove_file(dir.join("commands.json")).unwrap();
    first_start(&dir, &old, &settings).unwrap();
    assert!(!dir.join("commands.json").exists());
    assert_eq!(fs::read_to_string(dir.join("profiles.json")).unwrap(), "[]");
}
