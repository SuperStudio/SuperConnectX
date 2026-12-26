//! CLI 配置入口，保留无效 ID 和过期会话原有退出码。
use crate::{device::paths, invalid, problem};
use anyhow::Result;
use scx_core::local;
pub(super) use scx_core::local::valid_id;
#[cfg(unix)]
use std::os::unix::net::UnixStream;
use std::path::{Path, PathBuf};
#[cfg(windows)]
use uds_windows::UnixStream;

pub(super) fn runtime(root: Option<PathBuf>, create: bool) -> Result<PathBuf> {
    local::runtime(&paths(root)?.0, create)
}

pub(super) fn channel(dir: &Path, id: &str) -> Result<UnixStream> {
    if !valid_id(id) {
        return Err(invalid("无效会话 ID"));
    }
    local::channel(dir, id).map_err(|e| problem(3, e))
}
