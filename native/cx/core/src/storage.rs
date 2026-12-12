//! 多进程共用的受限读取、同目录原子替换。锁覆盖整个读取、合并、替换过程。
use crate::err;
use serde::Serialize;
use std::{
    fs,
    io::{Read, Write},
    path::Path,
};
pub const LIMIT: u64 = 2 * 1024 * 1024;
type Result<T> = std::result::Result<T, String>;
pub fn lock(dir: &Path, name: &str) -> Result<fs::File> {
    fs::create_dir_all(dir).map_err(err)?;
    let file = fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(dir.join(name))
        .map_err(err)?;
    file.lock().map_err(err)?;
    Ok(file)
}
pub fn bounded(input: impl Read) -> Result<Vec<u8>> {
    let mut buf = vec![];
    input.take(LIMIT + 1).read_to_end(&mut buf).map_err(err)?;
    if buf.len() as u64 > LIMIT {
        return Err("配置文件超过 2 MiB".into());
    }
    Ok(buf)
}
pub fn save<T: Serialize + ?Sized>(path: &Path, items: &T) -> Result<()> {
    let dir = path.parent().ok_or("配置路径无效")?;
    fs::create_dir_all(dir).map_err(err)?;
    let mut tmp = tempfile::NamedTempFile::new_in(dir).map_err(err)?;
    let bytes = serde_json::to_vec(items).map_err(err)?;
    if bytes.len() as u64 > LIMIT {
        return Err("配置文件过大".into());
    }
    tmp.write_all(&bytes).map_err(err)?;
    tmp.as_file().sync_all().map_err(err)?;
    tmp.persist(path).map_err(err)?;
    Ok(())
}
