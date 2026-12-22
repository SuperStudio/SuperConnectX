//! 已登记日志的保留策略清理；只删除登记且位于日志目录内的普通文件。
use super::Result;
use super::{
    catalog::{catalog, CATALOG},
    config::logs,
};
use crate::{err, profiles::save, sessions::Sessions};
use serde_json::{json, Value};
use std::{collections::HashSet, fs, path::Path, time::SystemTime};

pub(super) fn cleanup(dir: &Path, sessions: &Sessions, days: u64, count: usize) -> Result<Value> {
    // 先限定本轮可清理的文件，再取活动会话快照。期间新增的分卷留到下一轮，
    // 且读取会话时不能持有目录锁，否则会与分卷线程互锁。
    let initial = catalog(dir)?.into_iter().collect::<HashSet<_>>();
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
    // 候选按修改时间从新到旧排序，保留最近 count 个并按 days 淘汰过期文件。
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
