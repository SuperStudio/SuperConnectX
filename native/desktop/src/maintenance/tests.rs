use super::backup::{check_ui, list, next_date, snapshot};
use super::cleanup::cleanup;
use super::config::read;
use super::restore::restore;
use super::*;
use crate::profiles::save;
use crate::sessions::Sessions;
use chrono::Local;
use serde_json::{json, Value};
use std::{
    fs::{self, File},
    time::SystemTime,
};

#[test]
fn snapshot_restore_and_private_cleanup() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path();
    let path = dir.join("commands.json");
    save(&path, &json!({"groups":[],"commands":[]})).unwrap();
    let ui = json!({"scx.workspaces.v1":[{"name":"测试","layout":{"tabs":[{"endpoint":{"kind":"loop"}}]}}],
        "scx.frequent.v1":[["profile:测试"],[],[]],"scx.stars.serial":[0],"scx.sent.serial":["AT"],"scx.shortcuts":[{"action":"Tab:newConnection","keys":["Ctrl","N"]}]});
    assert!(snapshot(dir, &json!({"scx.sent.ssh":["secret"]}), &Value::Null).is_err());
    assert!(check_ui(&json!({"scx.workspaces.v1":[{"name":"测试","layout":{"tabs":[{"endpoint":{"kind":"ssh","password":"private"}}]}}]})).is_err());
    assert!(check_ui(&json!({"scx.stars.ssh":[1]})).is_err());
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
