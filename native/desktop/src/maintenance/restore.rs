//! 恢复备份：先在同目录暂存并校验整批配置，再写入并用恢复前快照回滚失败项。
use super::Result;
use super::{
    backup::{check_ui, list, read_snapshot, snapshot},
    config::CONFIG,
};
use crate::{err, profiles::save};
use serde_json::Value;
use std::{fs, path::Path};

pub(super) fn restore(dir: &Path, date: &str, ui: &Value, defaults: &Value) -> Result<Value> {
    if !list(dir)?.iter().any(|v| v["date"] == date) {
        return Err("找不到备份".into());
    }
    let data = read_snapshot(&dir.join("backups").join(format!("{date}.json")))?;
    apply_data(dir, &data, ui, defaults)
}

pub(super) fn apply_data(dir: &Path, data: &Value, ui: &Value, defaults: &Value) -> Result<Value> {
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
