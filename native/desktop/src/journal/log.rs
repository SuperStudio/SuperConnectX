//! Journal 组合日志行缓冲、接收聚合与分卷写入，公开方法保持原始终端日志 API。
use super::{
    files::SharedFiles, history::History, naming::stamp, options::Options, stream::StreamState,
    writer::Output,
};
use std::{io, path::Path, time::Duration};

pub struct Journal {
    options: Options,
    pub(super) stream: StreamState,
    history: History,
    pub(super) output: Output,
}

// 写入与行缓冲严格按同一顺序提交：落盘失败时不推进内存行号和缓冲，避免导出与界面出现
// 文件中不存在的行。时间偏移和分卷切换只在 Output 内处理。
fn push_line(
    options: &Options,
    history: &mut History,
    output: &mut Output,
    text: String,
    tx: bool,
    time: &str,
) -> io::Result<()> {
    if output.stores() {
        let row = options.format_row(&text, tx, time);
        output.write_row(&row)?;
    }
    history.push(text, tx, time, options.max_display_text);
    Ok(())
}

impl Journal {
    pub fn new(options: Options, files: SharedFiles, dir: &Path, port: &str) -> io::Result<Self> {
        options.validate()?;
        let output = Output::open(&options, files, dir, port)?;
        Ok(Self {
            options,
            stream: StreamState::new(),
            history: History::default(),
            output,
        })
    }

    pub fn rotate(&mut self) -> io::Result<()> {
        self.commit_pending()?;
        self.output.rotate()
    }

    // 导出中的尾行只写到副本，后续收到的字节仍可拼回当前行。
    pub fn snapshot_tail(&mut self) -> io::Result<String> {
        self.flush()?;
        Ok(match self.stream.tail_text() {
            Some(text) => self.options.format_row(&text, false, &stamp()),
            None => String::new(),
        })
    }

    pub(super) fn push(&mut self, text: String, tx: bool, time: &str) -> io::Result<()> {
        push_line(
            &self.options,
            &mut self.history,
            &mut self.output,
            text,
            tx,
            time,
        )
    }

    pub fn interactive(&mut self, on: bool) -> io::Result<()> {
        self.commit_pending()?;
        self.stream.reset_terminal_and_crlf();
        self.options.interactive = on;
        Ok(())
    }

    pub fn receive(&mut self, data: &[u8]) -> io::Result<()> {
        if data.is_empty() {
            return Ok(());
        }
        let time = stamp();
        let interactive = self.options.interactive;
        let Self {
            options,
            stream,
            history,
            output,
        } = self;
        // 拆借用各子状态，让接收解析可以在每次完整行产生时立即写入并保持错误短路。
        stream.feed(data, interactive, |text| {
            push_line(options, history, output, text, false, &time)
        })
    }

    pub fn sent(&mut self, text: String) -> io::Result<()> {
        // 驱动分段写入时，首段回显可能比最后一段的写入回执更早到达。
        // TX 和 RX 独立分行，写成功不能强制提交尚未接收完整的 RX 行。
        let time = stamp();
        // 多行发送也按实际行写入时间和方向，CRLF 视为一个换行。
        for line in text.replace("\r\n", "\n").split(['\r', '\n']) {
            self.push(line.to_owned(), true, &time)?;
        }
        Ok(())
    }

    fn commit_pending(&mut self) -> io::Result<()> {
        if self.options.interactive {
            let text = self.stream.commit_interactive();
            if !text.is_empty() {
                self.push(text, false, &stamp())?;
            }
            return Ok(());
        }
        if let Some(text) = self.stream.take_pending() {
            self.push(text, false, &stamp())?;
        }
        Ok(())
    }

    pub fn tick(&mut self) -> io::Result<bool> {
        let changed = self.stream.has_pending()
            && self.options.packet_ms != 0
            && self.stream.elapsed() >= Duration::from_millis(self.options.packet_ms.into());
        if changed {
            self.commit_pending()?
        }
        // flush_ms 为 0 时，每次读返回都落盘。读超时是 25 ms，持续有数据大约 40 次/秒。
        if self.output.should_flush(self.options.flush_ms) {
            self.output.flush()?
        }
        Ok(changed)
    }

    pub(super) fn flush(&mut self) -> io::Result<()> {
        self.output.flush()
    }

    pub fn finish(&mut self) -> io::Result<()> {
        self.commit_pending()?;
        self.flush()
    }

    pub fn clear(&mut self) -> io::Result<()> {
        self.commit_pending()?;
        self.stream.reset_terminal_and_crlf();
        self.history.clear();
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

    // 仅返回工作区仍保留的行，不能通过 独立终端窗口 传入路径读取任意文件。
    pub fn tail(&self, limit: usize, max_bytes: usize) -> (Vec<String>, bool) {
        self.history.tail(limit, max_bytes)
    }

    pub fn show_log(&mut self, show: bool) {
        self.history.hidden = !show;
    }

    pub fn first_seq(&self) -> Option<u64> {
        self.history.first_seq()
    }

    pub fn after(&self, seq: u64) -> Vec<super::history::Line> {
        self.history.after(seq)
    }
}
