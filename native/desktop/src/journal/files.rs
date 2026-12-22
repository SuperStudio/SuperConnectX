//! 已登记日志分卷集合、导出与清理保护。
use std::{
    collections::VecDeque,
    fs::File,
    io::{self, Read, Seek, Write},
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
};

#[derive(Default)]
pub struct Files {
    pub catalog: Option<PathBuf>,
    pub raw: Option<PathBuf>,
    // 不依赖可见时间戳。每秒只记一处起始偏移，分卷仍沿用累计字节数。
    pub(super) cuts: VecDeque<(i64, u64)>,
    pub parts: Vec<PathBuf>,
    pub(super) rotation_pending: bool,
}

pub type SharedFiles = Arc<Mutex<Files>>;

impl Files {
    pub(super) fn add(&mut self, path: PathBuf) -> io::Result<()> {
        if let Some(dir) = &self.catalog {
            crate::maintenance::register(dir, &path).map_err(io::Error::other)?;
        }
        // 首卷不提醒；同一轮检查前的多次切卷合并，避免高吞吐串口刷屏。
        self.rotation_pending = !self.parts.is_empty();
        self.parts.push(path);
        Ok(())
    }
    pub fn take_rotation(&mut self) -> bool {
        std::mem::take(&mut self.rotation_pending)
    }
    pub(super) fn mark(&mut self, second: i64, offset: u64) {
        if self.cuts.back().is_none_or(|(s, _)| *s != second) {
            self.cuts.push_back((second, offset));
            while self
                .cuts
                .front()
                .is_some_and(|(s, _)| *s < second - 168 * 3600)
                || self.cuts.len() > 604801
            {
                self.cuts.pop_front();
            }
        }
    }
    pub fn skip(&self, hours: u32, now: i64) -> u64 {
        if hours == 0 {
            return 0;
        }
        self.cuts
            .iter()
            .find(|(s, _)| *s >= now - i64::from(hours) * 3600)
            .map_or(u64::MAX, |(_, offset)| *offset)
    }
    pub fn protects(&self, path: &Path) -> io::Result<bool> {
        for source in self.raw.iter().chain(&self.parts) {
            if source == path || (source.try_exists()? && same_file::is_same_file(source, path)?) {
                return Ok(true);
            }
        }
        Ok(false)
    }
}

// 每次导出固定分卷长度，持续采集时只复制发起导出前的数据。
pub fn export(parts: &[(PathBuf, u64)], out: &mut impl Write, mut skip: u64) -> io::Result<()> {
    for (path, len) in parts {
        if skip >= *len {
            skip -= *len;
            continue;
        }
        let mut file = File::open(path)?;
        file.seek(io::SeekFrom::Start(skip))?;
        let count = len - skip;
        skip = 0;
        if io::copy(&mut file.take(count), out)? != count {
            return Err(io::Error::new(
                io::ErrorKind::UnexpectedEof,
                "导出时日志分卷被截断",
            ));
        }
    }
    Ok(())
}
