//! 当前用户私有会话目录的创建、权限校验与套接字定位。
use super::ipc::TTL;
use crate::{device::paths, invalid, problem};
use anyhow::{ensure, Result};
#[cfg(unix)]
use std::os::unix::{
    fs::{DirBuilderExt, MetadataExt},
    net::UnixStream,
};
use std::{
    fs,
    hash::{DefaultHasher, Hash, Hasher},
    io,
    path::{Path, PathBuf},
};
#[cfg(windows)]
use uds_windows::UnixStream;

pub(super) fn runtime(root: Option<PathBuf>, create: bool) -> Result<PathBuf> {
    let path = std::path::absolute(paths(root)?.0)?;
    let mut hash = DefaultHasher::new();
    path.canonicalize().unwrap_or(path).hash(&mut hash);
    runtime_dir(hash.finish(), create)
}
#[cfg(windows)]
fn runtime_dir(hash: u64, create: bool) -> Result<PathBuf> {
    // Windows 使用当前用户的 LocalAppData 权限，拒绝重解析点及公共临时目录回退。
    use std::os::windows::fs::MetadataExt;
    let dir = dirs::data_local_dir()
        .ok_or_else(|| invalid("找不到用户本地目录"))?
        .join(format!("cx-{hash:016x}"));
    if create {
        fs::create_dir_all(&dir)?;
    }
    if let Ok(m) = dir.symlink_metadata() {
        ensure!(
            m.is_dir() && m.file_attributes() & 0x400 == 0,
            "会话目录无效"
        );
    }
    Ok(dir)
}
#[cfg(unix)]
fn runtime_dir(hash: u64, create: bool) -> Result<PathBuf> {
    let uid = rustix::process::geteuid().as_raw();
    let dir = PathBuf::from(format!("/tmp/cx-{uid}-{hash:016x}"));
    if create {
        if let Err(e) = fs::DirBuilder::new().mode(0o700).create(&dir) {
            if e.kind() != io::ErrorKind::AlreadyExists {
                return Err(e.into());
            }
        }
    }
    if let Ok(m) = dir.symlink_metadata() {
        // 只接受当前用户所有且组/其他用户无权限的目录，防止伪造会话套接字。
        ensure!(
            m.is_dir() && m.uid() == uid && m.mode() & 0o077 == 0,
            "会话目录权限无效"
        );
    } else if create {
        return Err(invalid("会话目录不可用"));
    }
    Ok(dir)
}
pub(super) fn valid_id(id: &str) -> bool {
    id.len() == 21 && id.starts_with('S') && id.bytes().all(|b| b.is_ascii_alphanumeric())
}
pub(super) fn channel(dir: &Path, id: &str) -> Result<UnixStream> {
    if !valid_id(id) {
        return Err(invalid("无效会话 ID"));
    }
    let socket = UnixStream::connect(dir.join(id).join("owner"))
        .map_err(|_| problem(3, "会话已结束或不存在"))?;
    socket.set_read_timeout(Some(TTL))?;
    socket.set_write_timeout(Some(TTL))?;
    Ok(socket)
}
