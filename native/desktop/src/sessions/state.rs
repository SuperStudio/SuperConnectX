//! 会话注册表与锁入口。
//!
//! 锁顺序不变量：Sessions/Registry → Screen → SharedFiles；持有 Screen 锁时不得再取
//! 会话表锁；持有会话表锁不得等待 Connection::order 或 worker。这里只保存注册表与
//! 查找 helper，不把 Screen 或 SharedFiles 的状态复制到其他模块。
use super::transport::Connection;
use super::Result;
use crate::err;
use crate::journal::SharedFiles;
use std::{
    collections::{HashMap, HashSet},
    path::PathBuf,
    sync::{Arc, Mutex},
};

#[derive(Default)]
pub struct Registry {
    pub(super) active: HashMap<u32, Connection>,
    pub(super) stopped: bool,
    pub(crate) files: HashMap<u32, SharedFiles>,
}
pub type Sessions = Arc<Mutex<Registry>>;

pub fn protected_files(state: &Sessions) -> Result<HashSet<PathBuf>> {
    let registry = state.lock().map_err(err)?;
    let mut paths = HashSet::new();
    for handle in registry.files.values() {
        let files = handle.lock().map_err(err)?;
        paths.extend(files.parts.iter().chain(&files.raw).cloned());
    }
    Ok(paths)
}

pub fn has_active(state: &Sessions) -> Result<bool> {
    Ok(!state.lock().map_err(err)?.active.is_empty())
}

// 查询目标连接时只短暂持有会话表锁，调用方在回调里只能做轻量读取。
pub(super) fn current<T>(
    state: &Sessions,
    id: u32,
    action: impl FnOnce(&Connection) -> Result<T>,
) -> Result<T> {
    let slot = state.lock().map_err(err)?;
    action(slot.active.get(&id).ok_or("连接已失效")?)
}
