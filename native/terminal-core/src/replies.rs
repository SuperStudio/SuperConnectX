//! VT 设备应答收集。
use alacritty_terminal::event::{Event, EventListener};
use std::sync::{Arc, Mutex};

#[derive(Clone, Default)]
pub(super) struct Replies(Arc<Mutex<String>>);

impl Replies {
    // 取出并清空本次解析期间设备产生的应答，写回由桌面按需处理。
    pub(super) fn take_reply(&self) -> String {
        std::mem::take(&mut *self.0.lock().unwrap())
    }
}

impl EventListener for Replies {
    fn send_event(&self, event: Event) {
        // 仅转发 VT 设备应答。忽略远端剪贴板、窗口标题和其他系统操作。
        if let Event::PtyWrite(text) = event {
            self.0.lock().unwrap().push_str(&text);
        }
    }
}
