//! 已登记日志分卷目录：journal-files.json 的所有读写都在 CATALOG 锁下串行。
use super::Result;
use crate::{err, profiles::save};
use std::{
    path::{Path, PathBuf},
    sync::Mutex,
};

pub(super) static CATALOG: Mutex<()> = Mutex::new(());

pub(super) fn catalog(dir: &Path) -> Result<Vec<PathBuf>> {
    let file = dir.join("journal-files.json");
    if !file.exists() {
        return Ok(vec![]);
    }
    serde_json::from_value(super::config::read(&file)?).map_err(err)
}

pub fn register(dir: &Path, path: &Path) -> Result<()> {
    let _guard = CATALOG.lock().map_err(err)?;
    let mut list = catalog(dir)?;
    list.push(path.to_owned());
    save(&dir.join("journal-files.json"), &list)
}
