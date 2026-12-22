//! 配置文件读取与日志目录解析。
use super::Result;
use crate::{err, profiles::bounded};
use serde_json::Value;
use std::{
    fs::File,
    path::{Path, PathBuf},
};

// 快照/恢复只处理这四份配置；未写入的配置由默认值补齐，不能恢复任意路径。
pub(super) const CONFIG: [&str; 4] = [
    "settings.json",
    "profiles.json",
    "commands.json",
    "serial-preferences.json",
];

pub(super) fn read(path: &Path) -> Result<Value> {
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
