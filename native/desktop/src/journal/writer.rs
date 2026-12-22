//! 日志分卷输出：首卷创建、按大小切卷、按时间登记清理偏移与延迟刷盘。
use super::{files::SharedFiles, naming::file_label, options::Options};
use chrono::Local;
use std::{
    fs::{self, File},
    io::{self, BufWriter, Write},
    path::Path,
    time::{Duration, Instant},
};

// 文件句柄只在 Journal 内独占；SharedFiles 锁只用于登记新分卷与记录跳读偏移。
pub(super) struct Output {
    pub(super) files: SharedFiles,
    writer: Option<BufWriter<File>>,
    size: u64,
    pub(super) limit: u64,
    dirty: bool,
    last_flush: Instant,
    total: u64,
    second: i64,
}

impl Output {
    pub(super) fn open(
        options: &Options,
        files: SharedFiles,
        dir: &Path,
        port: &str,
    ) -> io::Result<Self> {
        let mut output = Self {
            files,
            writer: None,
            size: 0,
            limit: u64::from(options.split_mb) * 1024 * 1024,
            dirty: false,
            last_flush: Instant::now(),
            total: 0,
            second: i64::MIN,
        };
        if options.enabled {
            fs::create_dir_all(dir)?;
            let label = file_label(&options.log_file_name, port, &options.remark, Local::now());
            let prefix = format!("SCX-{label}-");
            let (file, path) = tempfile::Builder::new()
                .prefix(&prefix)
                .suffix(".log")
                .tempfile_in(dir)?
                .keep()?;
            output.files.lock().unwrap().add(path)?;
            output.writer = Some(BufWriter::with_capacity(65536, file));
        }
        Ok(output)
    }

    pub(super) fn stores(&self) -> bool {
        self.writer.is_some()
    }

    // 先切卷再写当前行，避免单行超过分卷上限时写入空卷；时间偏移按累计字节数记录。
    pub(super) fn write_row(&mut self, row: &str) -> io::Result<()> {
        if self.writer.is_none() {
            return Ok(());
        }
        if self.limit > 0 && self.size > 0 && self.size + row.len() as u64 > self.limit {
            self.rotate()?;
        }
        self.writer.as_mut().unwrap().write_all(row.as_bytes())?;
        let now = chrono::Utc::now().timestamp();
        if self.second != now {
            self.files.lock().unwrap().mark(now, self.total);
            self.second = now;
        }
        self.total += row.len() as u64;
        self.size += row.len() as u64;
        self.dirty = true;
        Ok(())
    }

    pub(super) fn rotate(&mut self) -> io::Result<()> {
        self.flush()?;
        // 切卷期间保持 SharedFiles 锁，避免登记与清理同时看到的目录不一致。
        let mut files = self.files.lock().unwrap();
        let Some(first) = files.parts.first() else {
            return Err(io::Error::other("未开启串口日志存储"));
        };
        let path = first.with_extension(format!("{:04}.log", files.parts.len()));
        let next = crate::sessions::new_log(&path)?;
        files.add(path)?;
        self.writer = Some(BufWriter::with_capacity(65536, next));
        self.size = 0;
        Ok(())
    }

    pub(super) fn flush(&mut self) -> io::Result<()> {
        if let Some(w) = &mut self.writer {
            w.flush()?
        }
        self.dirty = false;
        self.last_flush = Instant::now();
        Ok(())
    }

    // flush_ms 为 0 时，每次读返回都落盘；由 tick 按固定间隔调用。
    pub(super) fn should_flush(&self, flush_ms: u32) -> bool {
        self.dirty && self.last_flush.elapsed() >= Duration::from_millis(flush_ms.into())
    }
}
