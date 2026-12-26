//! 屏幕、帧快照与显示唤醒。
//!
//! 可见状态（网格、日志视图、最近接收字节、编码器、调试台应答订阅）都挂在同一 Screen
//! 上并由 Display.state 锁保护；revision 的递增与 changed 的唤醒必须同属该锁（通过
//! Display::mark_changed / notify），否则等待者可能错过变化或看到错配的增量帧。
//! frame(seen, after) 以 revision 判断无变化，after 只返回新增日志帧。持有
//! Display.state 锁时不得获取会话表锁。
use super::Result;
use crate::err;
use crate::journal::{self, Journal};
use crate::redaction;
use crate::serial::Codec;
use scx_terminal_core::EmbeddedTerminal;
use serde::Serialize;
use std::{
    collections::VecDeque,
    io,
    sync::{mpsc::SyncSender, Condvar, Mutex},
    time::Duration,
};

#[derive(Default)]
pub(super) struct Screen {
    pub(super) grid: EmbeddedTerminal,
    pub(super) journal: Option<Journal>,
    pub(super) redaction: redaction::InputGuard,
    // 仅串口保留最近 64 KiB，供用户按需查看原始接收快照。
    pub(super) recent: Option<VecDeque<u8>>,
    // 独立的 RX 窗口与 socket 写入者。新串口启用新 ID，不沿用旧连接的游标或占用。
    pub(super) cli_writer: std::sync::Weak<()>,
    pub(super) cli_error: Option<String>,
    pub(super) cli_share: Option<scx_core::local::Share>,
    pub(super) serial_name: Option<String>,
    pub(super) codec: Codec,
    pub(super) lab_reply: Option<SyncSender<Vec<u8>>>,
    // 调试台仅在主动开始监视后分配采样队列，与应答通道独立。
    pub(super) capture_allowed: bool,
    pub(super) datagram: bool,
    pub(super) scope: Option<Box<super::instruments::Tap>>,
    pub(super) task: Option<super::instruments::Subscription>,
    pub(super) cancelled_task: Option<String>,
    pub(super) capture: Option<scx_core::bench::Recorder>,
    pub(super) feed: Option<crate::lab::Feed>,
    // 接收队列满时发送端会提前释放。等待端退出前不能让下一个请求占用同一槽位。
    pub(super) lab_waiting: bool,
    app_cursor: bool,
    bracketed: bool,
    pub(super) revision: u64,
    pub(super) rx: u64,
    pub(super) tx: u64,
    pub(super) log_failed: bool,
    pub(super) error: Option<String>,
}

impl Screen {
    pub(super) fn new(
        grid: EmbeddedTerminal,
        journal: Option<Journal>,
        codec: Codec,
        keep_recent: bool,
    ) -> Self {
        Self {
            grid,
            journal,
            codec,
            recent: keep_recent.then(Default::default),
            revision: 1,
            ..Default::default()
        }
    }

    pub(super) fn receive(&mut self, data: &[u8]) -> io::Result<()> {
        // 串口设备可能会回显输入，禁止把 VT 查询的应答自动写回设备。
        if let Some(window) = &mut self.recent {
            append_recent(window, data);
            if let Some(share) = &self.cli_share {
                share.receive(data);
            }
        }
        // 先保留未经字符解码的 RX，避免非 UTF-8 和二进制帧在显示转换中丢失。
        if let Some(recorder) = &mut self.capture {
            recorder.push(false, data, false);
        }
        if let Some(scope) = &mut self.scope {
            scope.input(data)
        }
        if let Some(task) = &mut self.task {
            task.receive(data)
        }
        let decoded = self.codec.display(data);
        if let Some(feed) = &mut self.feed {
            feed.receive(decoded);
        }
        self.redaction.observe(data);
        if let Some(j) = &mut self.journal {
            j.receive(decoded)?;
        }
        // 只有等待命令应答时才复制新接收的字节，队列拥塞不能阻塞真实采集。
        if let Some(sender) = &self.lab_reply {
            if sender.try_send(decoded.to_vec()).is_err() {
                self.lab_reply = None;
            }
        }
        let modes = self.grid.write(decoded);
        self.app_cursor = modes.app_cursor;
        self.bracketed = modes.bracketed;
        self.rx += data.len() as u64;
        self.revision += 1;
        Ok(())
    }

    pub(super) fn frame(&self, seen: u64, after: Option<u64>) -> Option<Frame> {
        if self.revision == seen {
            return None;
        }
        let lines = after.and_then(|seq| self.journal.as_ref().map(|j| j.after(seq)));
        if let Some(lines) = lines {
            return Some(Frame {
                alternate: false,
                size: None,
                lines: Some(lines),
                highlight: None,
                hits: Vec::new(),
                wrapped: Vec::new(),
                oldest: self.journal.as_ref().and_then(Journal::first_seq),
                app_cursor: false,
                bracketed: false,
                revision: self.revision,
                rx: self.rx,
                tx: self.tx,
                log_failed: self.log_failed,
                error: self.error.clone(),
                x: -1,
                y: -1,
                offset: 0,
                spans: vec![],
                text: String::new(),
            });
        }
        let f = self.grid.render_frame();
        Some(Frame {
            alternate: self.grid.alternate(),
            size: Some(self.grid.size()),
            lines: None,
            highlight: self.grid.highlight(),
            hits: self.grid.visible_hits(),
            wrapped: self.grid.wrapped_rows(),
            oldest: None,
            app_cursor: self.app_cursor,
            bracketed: self.bracketed,
            revision: self.revision,
            rx: self.rx,
            tx: self.tx,
            log_failed: self.log_failed,
            error: self.error.clone(),
            x: f.x,
            y: f.y,
            offset: f.offset,
            spans: f.spans,
            text: f.text,
        })
    }
}

#[derive(Serialize)]
pub struct Frame {
    alternate: bool,
    // 搜索和选区坐标属于当前网格。日志模式没有网格，不增加日志帧的数据量。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) size: Option<(u32, u32)>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) lines: Option<Vec<journal::Line>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) highlight: Option<[i32; 2]>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    hits: Vec<[i32; 2]>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    wrapped: Vec<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    oldest: Option<u64>,
    app_cursor: bool,
    bracketed: bool,
    pub(super) revision: u64,
    pub(super) rx: u64,
    pub(super) tx: u64,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    log_failed: bool,
    error: Option<String>,
    x: i32,
    y: i32,
    offset: u32,
    spans: Vec<u32>,
    text: String,
}

// 空闲时挂起一次读帧请求，收到数据、改变视口或断开时唤醒，不持有连接表锁。
#[derive(Default)]
pub(super) struct Display {
    pub(super) state: Mutex<Screen>,
    changed: Condvar,
}

impl Display {
    pub(super) fn new(state: Screen) -> Self {
        Self {
            state: Mutex::new(state),
            ..Default::default()
        }
    }

    // 调用方必须已持有 self.state 锁；递增 revision 后在同一临界区唤醒等待者。
    pub(super) fn mark_changed(&self, screen: &mut Screen) {
        screen.revision += 1;
        self.changed.notify_all();
    }

    // 用于 Screen::receive 已在锁内递增 revision 的场景，调用方负责先释放锁。
    pub(super) fn notify(&self) {
        self.changed.notify_all();
    }

    pub(super) fn snapshot(
        &self,
        seen: u64,
        wait: bool,
        after: Option<u64>,
    ) -> Result<Option<Frame>> {
        let mut guard = self.state.lock().map_err(err)?;
        if wait && guard.revision == seen {
            guard = self
                .changed
                .wait_timeout_while(guard, Duration::from_secs(1), |s| s.revision == seen)
                .map_err(err)?
                .0;
        }
        Ok(guard.frame(seen, after))
    }
}

pub(super) fn append_recent(window: &mut VecDeque<u8>, data: &[u8]) {
    const MAX: usize = 64 * 1024;
    let tail = &data[data.len().saturating_sub(MAX)..];
    window.drain(..(window.len() + tail.len()).saturating_sub(MAX));
    window.extend(tail)
}
