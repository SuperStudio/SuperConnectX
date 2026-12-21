//! 串口日志独立于 VT 网格。回滚、清屏和改变窗口大小均不改写会话文件。
use chrono::{DateTime, Datelike, Local, Timelike};
use serde::{Deserialize, Serialize};
use std::{
    collections::VecDeque,
    fs::{self, File},
    io::{self, BufWriter, Read, Seek, Write},
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

pub fn default_display() -> u32 {
    4
}
pub fn default_template() -> String {
    "%C-%Y%MM%DD-%hh%mm%ss".into()
}
// 名称模板只生成单个文件名，不允许设备名或备注改变目录。随机后缀防止同秒重连覆盖。
fn file_label(template: &str, port: &str, remark: &str, now: DateTime<Local>) -> String {
    // 同一个字段先匹配补零写法。端口和备注是用户文本，不能再次被当作模板展开。
    let port = port.rsplit(['/', '\\']).next().unwrap_or("serial");
    let millis = now.timestamp_subsec_millis();
    let tokens = [
        ("%C", port.to_owned()),
        ("%R", remark.to_owned()),
        ("%Y", now.year().to_string()),
        ("%MM", format!("{:02}", now.month())),
        ("%M", now.month().to_string()),
        ("%DD", format!("{:02}", now.day())),
        ("%D", now.day().to_string()),
        ("%hh", format!("{:02}", now.hour())),
        ("%h", now.hour().to_string()),
        ("%mm", format!("{:02}", now.minute())),
        ("%m", now.minute().to_string()),
        ("%ss", format!("{:02}", now.second())),
        ("%s", now.second().to_string()),
        ("%fff", format!("{millis:03}")),
        ("%f", millis.to_string()),
    ];
    let mut rest = template;
    let mut s = String::new();
    while let Some((prefix, suffix)) = rest.split_once('%') {
        s.push_str(prefix);
        if let Some((key, value)) = tokens.iter().find(|(key, _)| suffix.starts_with(&key[1..])) {
            s.push_str(value);
            rest = &suffix[key.len() - 1..];
        } else {
            s.push('%');
            rest = suffix;
        }
    }
    s.push_str(rest);
    let safe: String = s
        .chars()
        .take(48)
        .map(|c| {
            if c.is_alphanumeric() || matches!(c, '-' | '_' | '.' | '[' | ']' | ' ') {
                c
            } else {
                '_'
            }
        })
        .collect();
    if safe.is_empty() {
        "serial".into()
    } else {
        safe
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Options {
    #[serde(default)]
    pub interactive: bool,
    pub enabled: bool,
    #[serde(default = "default_display")]
    pub max_display_text: u32,
    #[serde(default = "default_template")]
    pub log_file_name: String,
    #[serde(default)]
    pub remark: String,
    pub split_mb: u32,
    pub flush_ms: u32,
    pub packet_ms: u32,
    pub timestamp: bool,
    pub tx_prefix: String,
    pub rx_prefix: String,
}

#[derive(Default)]
pub struct Files {
    pub catalog: Option<PathBuf>,
    pub raw: Option<PathBuf>,
    // 不依赖可见时间戳。每秒只记一处起始偏移，分卷仍沿用累计字节数。
    cuts: VecDeque<(i64, u64)>,
    pub parts: Vec<PathBuf>,
}

pub type SharedFiles = Arc<Mutex<Files>>;

impl Files {
    fn add(&mut self, path: PathBuf) -> io::Result<()> {
        if let Some(dir) = &self.catalog {
            crate::maintenance::register(dir, &path).map_err(io::Error::other)?;
        }
        self.parts.push(path);
        Ok(())
    }
    fn mark(&mut self, second: i64, offset: u64) {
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

#[derive(Clone, Serialize)]
pub struct Line {
    seq: u64,
    time: String,
    tx: bool,
    text: String,
}

pub struct Journal {
    lines: VecDeque<Line>,
    seq: u64,
    bytes: usize,
    pending: Vec<u8>,
    since: Instant,
    skip_lf: bool,
    terminal: crate::terminal_log::TerminalLine,
    total: u64,
    second: i64,
    files: SharedFiles,
    writer: Option<BufWriter<File>>,
    size: u64,
    limit: u64,
    dirty: bool,
    last_flush: Instant,
    options: Options,
}

impl Journal {
    pub fn new(options: Options, files: SharedFiles, dir: &Path, port: &str) -> io::Result<Self> {
        if !(1..=100).contains(&options.max_display_text)
            || options.log_file_name.len() > 256
            || options.split_mb > 100
            || options.flush_ms > 10000
            || options.packet_ms > 60000
            || [&options.tx_prefix, &options.rx_prefix]
                .iter()
                .any(|s| s.len() > 256 || s.chars().any(char::is_control))
        {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "串口日志参数无效",
            ));
        }
        let mut journal = Self {
            lines: VecDeque::new(),
            seq: 0,
            bytes: 0,
            pending: Vec::new(),
            since: Instant::now(),
            skip_lf: false,
            terminal: Default::default(),
            total: 0,
            second: i64::MIN,
            files,
            writer: None,
            size: 0,
            limit: u64::from(options.split_mb) * 1024 * 1024,
            dirty: false,
            last_flush: Instant::now(),
            options,
        };
        if journal.options.enabled {
            fs::create_dir_all(dir)?;
            let label = file_label(
                &journal.options.log_file_name,
                port,
                &journal.options.remark,
                Local::now(),
            );
            let prefix = format!("SCX-{label}-");
            let (file, path) = tempfile::Builder::new()
                .prefix(&prefix)
                .suffix(".log")
                .tempfile_in(dir)?
                .keep()?;
            journal.files.lock().unwrap().add(path)?;
            journal.writer = Some(BufWriter::with_capacity(65536, file));
        }
        Ok(journal)
    }

    pub fn rotate(&mut self) -> io::Result<()> {
        self.commit_pending()?;
        self.rotate_file()
    }
    fn rotate_file(&mut self) -> io::Result<()> {
        self.flush()?;
        let mut files = self.files.lock().unwrap();
        let Some(first) = files.parts.first() else {
            return Err(io::Error::other("未开启串口日志存储"));
        };
        let path = first.with_extension(format!("{:04}.log", files.parts.len()));
        let next = super::sessions::new_log(&path)?;
        files.add(path)?;
        self.writer = Some(BufWriter::with_capacity(65536, next));
        self.size = 0;
        Ok(())
    }
    fn format_row(&self, text: &str, tx: bool, time: &str) -> String {
        let prefix = if tx {
            &self.options.tx_prefix
        } else {
            &self.options.rx_prefix
        };
        let mut row = String::new();
        if self.options.timestamp {
            row.push_str(&format!("[{time}] "));
        }
        if !prefix.is_empty() {
            row.push_str(prefix);
            row.push(' ')
        }
        row.push_str(text);
        row.push('\n');
        row
    }
    // 导出中的尾行只写到副本，后续收到的字节仍可拼回当前行。
    pub fn snapshot_tail(&mut self) -> io::Result<String> {
        self.flush()?;
        Ok(if self.terminal.pending() {
            self.format_row(&self.terminal.text(), false, &Self::stamp())
        } else if self.pending.is_empty() {
            String::new()
        } else {
            self.format_row(
                &String::from_utf8_lossy(&self.pending),
                false,
                &Self::stamp(),
            )
        })
    }
    fn push(&mut self, text: String, tx: bool, time: &str) -> io::Result<()> {
        if self.writer.is_some() {
            let row = self.format_row(&text, tx, time);
            if self.limit > 0 && self.size > 0 && self.size + row.len() as u64 > self.limit {
                self.rotate_file()?;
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
        }
        self.seq += 1;
        self.bytes += text.len();
        self.lines.push_back(Line {
            seq: self.seq,
            time: time.to_string(),
            tx,
            text,
        });
        while self.lines.len() > 10000
            || self.bytes > self.options.max_display_text as usize * 1024 * 1024
        {
            self.bytes -= self.lines.pop_front().unwrap().text.len()
        }
        Ok(())
    }
    fn stamp() -> String {
        Local::now().format("%Y-%m-%d %H:%M:%S%.3f").to_string()
    }
    pub fn interactive(&mut self, on: bool) -> io::Result<()> {
        self.commit_pending()?;
        self.terminal = Default::default();
        self.skip_lf = false;
        self.options.interactive = on;
        Ok(())
    }
    pub fn receive(&mut self, data: &[u8]) -> io::Result<()> {
        if data.is_empty() {
            return Ok(());
        }
        self.since = Instant::now();
        let time = Self::stamp();
        for &b in data {
            if self.options.interactive {
                if let Some(line) = self.terminal.byte(b) {
                    self.push(line, false, &time)?;
                }
                continue;
            }
            // CRLF 可能跨两次读取，单独的 CR 也必须保留原有进度行。
            if std::mem::take(&mut self.skip_lf) && b == b'\n' {
                continue;
            }
            if matches!(b, b'\r' | b'\n') {
                self.skip_lf = b == b'\r';
                let text = String::from_utf8_lossy(&self.pending).into_owned();
                self.pending.clear();
                self.push(text, false, &time)?;
            } else {
                // 编码器输出 UTF-8，在下一个字符开始前截断超长行，不能拆开多字节字符。
                if self.pending.len() >= 65536 && (b & 0xc0 != 0x80 || self.pending.len() >= 65539)
                {
                    self.commit_pending()?;
                }
                self.pending.push(b);
            }
        }
        Ok(())
    }
    pub fn sent(&mut self, text: String) -> io::Result<()> {
        // 驱动分段写入时，首段回显可能比最后一段的写入回执更早到达。
        // TX 和 RX 独立分行，写成功不能强制提交尚未接收完整的 RX 行。
        let time = Self::stamp();
        // 多行发送也按实际行写入时间和方向，CRLF 视为一个换行。
        for line in text.replace("\r\n", "\n").split(['\r', '\n']) {
            self.push(line.to_owned(), true, &time)?;
        }
        Ok(())
    }
    fn commit_pending(&mut self) -> io::Result<()> {
        if self.options.interactive {
            let text = self.terminal.take();
            if !text.is_empty() {
                self.push(text, false, &Self::stamp())?;
            }
            return Ok(());
        }
        if self.pending.is_empty() {
            return Ok(());
        }
        let text = String::from_utf8_lossy(&self.pending).into_owned();
        self.pending.clear();
        self.push(text, false, &Self::stamp())
    }
    pub fn tick(&mut self) -> io::Result<bool> {
        let changed = (!self.pending.is_empty() || self.terminal.pending())
            && self.options.packet_ms != 0
            && self.since.elapsed() >= Duration::from_millis(self.options.packet_ms.into());
        if changed {
            self.commit_pending()?
        }
        // flush_ms 为 0 时，每次读返回都落盘。读超时是 25 ms，持续有数据大约 40 次/秒。
        if self.dirty
            && self.last_flush.elapsed() >= Duration::from_millis(self.options.flush_ms.into())
        {
            self.flush()?
        }
        Ok(changed)
    }
    fn flush(&mut self) -> io::Result<()> {
        if let Some(w) = &mut self.writer {
            w.flush()?
        }
        self.dirty = false;
        self.last_flush = Instant::now();
        Ok(())
    }
    pub fn finish(&mut self) -> io::Result<()> {
        self.commit_pending()?;
        self.flush()
    }
    pub fn clear(&mut self) -> io::Result<()> {
        self.commit_pending()?;
        self.terminal = Default::default();
        self.skip_lf = false;
        self.lines.clear();
        self.bytes = 0;
        Ok(())
    }
    // 保留尚未换行的内容，下一次 tick 按新的空闲间隔决定是否提交。
    pub fn set_packet_timeout(&mut self, ms: u32) -> Result<(), String> {
        if ms > 60000 {
            return Err("分包超时应为 0 到 60000 毫秒".into());
        }
        self.options.packet_ms = ms;
        Ok(())
    }
    pub fn timestamp(&mut self, enabled: bool) {
        self.options.timestamp = enabled
    }
    // 仅返回工作区仍保留的行，不能通过 MCP 传入路径读取任意文件。
    pub fn tail(&self, limit: usize, max_bytes: usize) -> (Vec<String>, bool) {
        let mut remaining = max_bytes;
        let mut lines = Vec::new();
        for line in self.lines.iter().rev().take(limit) {
            if line.text.len() > remaining {
                break;
            }
            remaining -= line.text.len();
            lines.push(line.text.clone());
        }
        lines.reverse();
        let truncated =
            lines.len() < self.lines.len() || self.first_seq().is_some_and(|seq| seq > 1);
        (lines, truncated)
    }
    pub fn first_seq(&self) -> Option<u64> {
        self.lines.front().map(|line| line.seq)
    }
    pub fn after(&self, seq: u64) -> Vec<Line> {
        let start = self.lines.partition_point(|line| line.seq <= seq);
        self.lines.range(start..).cloned().collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn options() -> Options {
        Options {
            interactive: false,
            enabled: true,
            max_display_text: 4,
            log_file_name: default_template(),
            remark: String::new(),
            split_mb: 20,
            flush_ms: 100,
            packet_ms: 50,
            timestamp: false,
            tx_prefix: "TX".into(),
            rx_prefix: "RX".into(),
        }
    }
    #[test]
    fn interactive_log_and_timed_export() {
        let dir = tempfile::tempdir().unwrap();
        let files = SharedFiles::default();
        let mut j = Journal::new(options(), files.clone(), dir.path(), "test").unwrap();
        j.interactive(true).unwrap();
        for b in "10%\r20%\r\n\x1b[31m中X\x08文\x1b[0m\x1b]0;title\x07\n".as_bytes() {
            j.receive(&[*b]).unwrap();
        }
        j.rotate().unwrap();
        j.receive(b"tail\n").unwrap();
        j.finish().unwrap();
        let mut f = files.lock().unwrap();
        let mut parts = vec![];
        for path in &f.parts {
            parts.push((path.clone(), path.metadata().unwrap().len()));
        }
        let mut out = vec![];
        export(&parts, &mut out, 0).unwrap();
        assert_eq!(
            String::from_utf8(out).unwrap(),
            "RX 20%\nRX 中文\nRX tail\n"
        );
        f.cuts.clear();
        f.mark(0, 0);
        f.mark(3601, parts[0].1);
        let mut tail = vec![];
        export(&parts, &mut tail, f.skip(1, 3602)).unwrap();
        assert_eq!(tail, b"RX tail\n");
    }
    #[test]
    fn upstream_350_template_remark_and_padding() {
        use chrono::TimeZone;
        let now = Local
            .with_ymd_and_hms(2026, 1, 7, 9, 4, 5)
            .earliest()
            .unwrap()
            + chrono::Duration::milliseconds(8);
        assert_eq!(
            file_label("[%C-%R] %Y-%MM-%DD %hh-%mm-%ss.%fff", "COM5", "小核", now),
            "[COM5-小核] 2026-01-07 09-04-05.008"
        );
        assert_eq!(
            file_label("%C-%R-%M-%D-%h-%m-%s-%f", "COM7", "KERNEL", now),
            "COM7-KERNEL-1-7-9-4-5-8"
        );
        assert_eq!(file_label("%R", "COM5", "%C/../a\\b", now), "_C_.._a_b");
    }
    #[test]
    fn upstream_165_and_301_every_line_has_a_timestamp_and_direction() {
        let dir = tempfile::tempdir().unwrap();
        let files = SharedFiles::default();
        let mut opt = options();
        opt.timestamp = true;
        let mut j = Journal::new(opt, files.clone(), dir.path(), "COM7").unwrap();
        j.receive(b"one\r").unwrap();
        j.receive(b"\ntwo\n\nthree\r").unwrap();
        j.sent("four\r\nfive\nsix".into()).unwrap();
        j.finish().unwrap();
        let body = fs::read_to_string(&files.lock().unwrap().parts[0]).unwrap();
        let rows: Vec<_> = body
            .lines()
            .map(|line| {
                assert!(line.starts_with('['));
                line.split_once("] ").unwrap().1
            })
            .collect();
        assert_eq!(
            rows,
            ["RX one", "RX two", "RX ", "RX three", "TX four", "TX five", "TX six"]
        );
    }
    #[test]
    fn names_and_memory_budget_do_not_change_saved_content() {
        let now = Local::now();
        let name = file_label("%C-%R-%hh%mm%ss-%fff", "/dev/ttyUSB4", "A/..:B", now);
        assert_eq!(name, format!("ttyUSB4-A_.._B-{}", now.format("%H%M%S-%3f")));
        let mut opts = options();
        opts.max_display_text = 1;
        let dir = tempfile::tempdir().unwrap();
        let mut j = Journal::new(opts, SharedFiles::default(), dir.path(), "demo").unwrap();
        j.push("x".repeat(1024 * 1024), false, "").unwrap();
        j.push("ok".into(), false, "").unwrap();
        j.flush().unwrap();
        assert_eq!(j.after(0).len(), 1);
        assert!(
            fs::metadata(&j.files.lock().unwrap().parts[0])
                .unwrap()
                .len()
                > 1024 * 1024
        );
    }
    #[test]
    fn immediate_flush_writes_each_dirty_tick() {
        let dir = tempfile::tempdir().unwrap();
        let files = SharedFiles::default();
        let mut opts = options();
        opts.flush_ms = 0;
        opts.packet_ms = 0;
        let mut j = Journal::new(opts, files.clone(), dir.path(), "COM7").unwrap();
        j.receive(b"line\n").unwrap();
        let path = files.lock().unwrap().parts[0].clone();
        assert_eq!(fs::read_to_string(&path).unwrap(), "");
        assert!(!j.tick().unwrap());
        assert_eq!(fs::read_to_string(&path).unwrap(), "RX line\n");
        assert!(!j.tick().unwrap());
        assert_eq!(fs::metadata(&path).unwrap().len(), "RX line\n".len() as u64);
    }
    #[test]
    fn timeout_change_preserves_pending_text() {
        let dir = tempfile::tempdir().unwrap();
        let mut j = Journal::new(options(), SharedFiles::default(), dir.path(), "fixture").unwrap();
        j.receive(b"partial").unwrap();
        j.since = Instant::now() - Duration::from_secs(1);
        j.set_packet_timeout(0).unwrap();
        assert!(j.set_packet_timeout(60001).is_err());
        assert!(!j.tick().unwrap());
        j.set_packet_timeout(1).unwrap();
        assert!(j.tick().unwrap());
        assert_eq!(j.after(0)[0].text, "partial");
    }
    #[test]
    fn split_crlf_and_clear_do_not_truncate_export() {
        let dir = tempfile::tempdir().unwrap();
        let files = SharedFiles::default();
        let mut j = Journal::new(options(), files.clone(), dir.path(), "COM7").unwrap();
        j.receive(&[0xe4, 0xb8]).unwrap();
        j.receive(&[0xad, 13]).unwrap();
        j.receive(b"\nprogress\rnext\n").unwrap();
        assert_eq!(j.after(1).len(), 2);
        j.clear().unwrap();
        j.limit = 7;
        j.sent("AT".into()).unwrap();
        j.receive(b"tail").unwrap();
        j.finish().unwrap();
        assert_eq!(j.after(0).len(), 2);
        let files = files.lock().unwrap();
        assert_eq!(files.parts.len(), 3);
        let parts: Vec<_> = files
            .parts
            .iter()
            .map(|p| (p.clone(), fs::metadata(p).unwrap().len()))
            .collect();
        drop(files);
        j.limit = 0;
        j.receive(b"late\n").unwrap();
        j.finish().unwrap();
        let mut out = vec![];
        export(&parts, &mut out, 0).unwrap();
        assert_eq!(
            String::from_utf8(out).unwrap(),
            "RX 中\nRX progress\nRX next\nTX AT\nRX tail\n"
        )
    }
    #[test]
    fn pending_echo_survives_tx_and_utf8_boundaries_without_storage() {
        let dir = tempfile::tempdir().unwrap();
        let files = SharedFiles::default();
        let mut opts = options();
        opts.enabled = false;
        let mut journal = Journal::new(opts, files.clone(), dir.path(), "COM7").unwrap();
        let line = "中文🚀".repeat(7000);
        journal.receive(&line.as_bytes()[..512]).unwrap();
        journal.sent("AT".into()).unwrap();
        journal.receive(&line.as_bytes()[512..]).unwrap();
        journal.finish().unwrap();
        let rows = journal.after(0);
        assert_eq!(rows.len(), 3);
        assert!(rows[0].tx);
        assert_eq!(rows[1].text.clone() + &rows[2].text, line);
        assert!(files.lock().unwrap().parts.is_empty());
        assert!(dir.path().read_dir().unwrap().next().is_none());
    }

    #[test]
    fn exporting_during_receive_does_not_insert_a_line_break() {
        let dir = tempfile::tempdir().unwrap();
        let files = SharedFiles::default();
        let mut journal = Journal::new(options(), files.clone(), dir.path(), "COM1").unwrap();
        journal.receive(b"first\npar").unwrap();
        let tail = journal.snapshot_tail().unwrap();
        assert_eq!(tail, "RX par\n");
        assert_eq!(journal.after(0).len(), 1);
        journal.receive(b"tial\n").unwrap();
        journal.finish().unwrap();
        let path = files.lock().unwrap().parts[0].clone();
        assert_eq!(fs::read_to_string(path).unwrap(), "RX first\nRX partial\n");
    }

    #[test]
    fn reject_source_and_hard_link() {
        let dir = tempfile::tempdir().unwrap();
        let raw = dir.path().join("original");
        let link = dir.path().join("alias");
        fs::write(&raw, b"before").unwrap();
        fs::hard_link(&raw, &link).unwrap();
        let files = Files {
            raw: Some(raw.clone()),
            parts: vec![],
            ..Default::default()
        };
        assert!(files.protects(&raw).unwrap());
        assert!(files.protects(&link).unwrap());
        assert_eq!(fs::read(raw).unwrap(), b"before")
    }
}
