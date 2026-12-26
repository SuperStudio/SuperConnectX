//! 工作区内存中的日志行缓冲、容量淘汰与增量搜索。
use serde::Serialize;
use std::collections::VecDeque;

#[derive(Clone, Serialize)]
pub struct Line {
    #[serde(skip)]
    hidden: bool,
    pub(super) seq: u64,
    pub(super) time: String,
    pub(super) tx: bool,
    pub(super) text: String,
}

// 行缓冲独立于文件和终端流：写入端决定何时追加一行，这里只维护序号、字节上限与查询。
#[derive(Default)]
pub(super) struct History {
    lines: VecDeque<Line>,
    seq: u64,
    bytes: usize,
    pub(super) hidden: bool,
    visible: usize,
    trimmed: bool,
}

impl History {
    pub(super) fn push(&mut self, text: String, tx: bool, time: &str, max_display_text: u32) {
        // 日志写入 → 全量留给 独立终端窗口 → 可见行才占用 UI 序号，恢复显示时不会补播或误报丢行。
        if !self.hidden {
            self.seq += 1;
            self.visible += 1;
        }
        self.bytes += text.len();
        self.lines.push_back(Line {
            hidden: self.hidden,
            seq: self.seq,
            time: time.to_string(),
            tx,
            text,
        });
        while self.lines.len() > 10000 || self.bytes > max_display_text as usize * 1024 * 1024 {
            let old = self.lines.pop_front().unwrap();
            self.bytes -= old.text.len();
            self.visible -= usize::from(!old.hidden);
            self.trimmed = true;
        }
    }
    pub(super) fn clear(&mut self) {
        self.trimmed |= !self.lines.is_empty();
        self.visible = 0;
        self.lines.clear();
        self.bytes = 0;
    }
    // 仅返回工作区仍保留的行，不能通过 独立终端窗口 传入路径读取任意文件。
    pub(super) fn tail(&self, limit: usize, max_bytes: usize) -> (Vec<String>, bool) {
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
        let truncated = lines.len() < self.lines.len() || (self.trimmed && !self.lines.is_empty());
        (lines, truncated)
    }
    pub(super) fn first_seq(&self) -> Option<u64> {
        (self.visible > 0).then(|| self.seq - self.visible as u64 + 1)
    }
    pub(super) fn after(&self, seq: u64) -> Vec<Line> {
        // 隐藏期间轮询游标不动，避免每帧重复扫描整段不可见数据。
        if seq >= self.seq || self.visible == 0 {
            return Vec::new();
        }
        let start = self.lines.partition_point(|line| line.seq <= seq);
        self.lines
            .range(start..)
            .filter(|line| !line.hidden)
            .cloned()
            .collect()
    }
}
