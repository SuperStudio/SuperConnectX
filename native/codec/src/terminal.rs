//! 仅在 Node 边界转换对象和类型化数组，VT 解析与历史管理由两个桌面壳共用。
use napi_derive::napi;
use scx_terminal_core as vt;
#[napi(object)]
pub struct InputState {
    pub reply: String,
    pub app_cursor: bool,
    pub bracketed: bool,
    pub alternate: bool,
}

#[napi(object)]
pub struct TerminalFrame {
    pub x: i32,
    pub y: i32,
    pub offset: u32,
    pub spans: napi::bindgen_prelude::Uint32Array,
    pub text: String,
}

#[napi]
#[derive(Default)]
pub struct EmbeddedTerminal {
    inner: vt::EmbeddedTerminal,
}
#[napi]
impl EmbeddedTerminal {
    #[napi(constructor)]
    pub fn new(history: Option<u32>) -> Self {
        // Node-API 对照模块保持显式 10,000 行默认，供基准和兼容回归使用；
        // 不跟随桌面新安装的 3,000 行默认档位。
        Self {
            inner: vt::EmbeddedTerminal::with_history(history.unwrap_or(10000)),
        }
    }
    #[napi]
    pub fn set_history(&mut self, lines: u32) {
        self.inner.set_history(lines)
    }
    // 与桌面共用原始回滚偏好和自动预算规则，不使用前端换算的行数。
    #[napi]
    pub fn set_scrollback(&mut self, history: i32, max_display_text: u32) -> napi::Result<()> {
        self.inner
            .set_scrollback(history, max_display_text)
            .map_err(napi::Error::from_reason)
    }
    #[napi]
    pub fn history_limit(&self) -> u32 {
        self.inner.history_limit()
    }
    #[napi]
    pub fn resize(&mut self, cols: u32, rows: u32) {
        self.inner.resize(cols, rows)
    }
    #[napi]
    pub fn write(&mut self, input: &[u8]) -> InputState {
        let vt::InputState {
            reply,
            app_cursor,
            bracketed,
            alternate,
        } = self.inner.write(input);
        InputState {
            reply,
            app_cursor,
            bracketed,
            alternate,
        }
    }
    // 由 Node-API 转为 UTF-8，调用结束立即释放，避免突发日志积累临时 JS Buffer。
    #[napi]
    pub fn write_text(&mut self, input: String) -> InputState {
        self.write(input.as_bytes())
    }

    // 关闭标签时直接丢弃历史和解析状态，无需等 V8 回收包装对象。
    #[napi]
    pub fn dispose(&mut self) {
        *self = Self::default();
    }

    #[napi]
    pub fn scroll(&mut self, delta: i32) {
        self.inner.scroll(delta)
    }
    #[napi]
    pub fn clear(&mut self) {
        self.inner.clear()
    }
    #[napi]
    pub fn text(&self, start: i32, end: i32) -> String {
        self.inner.text(start, end)
    }
    #[napi]
    pub fn render_frame(&self) -> TerminalFrame {
        let vt::TerminalFrame {
            x,
            y,
            offset,
            spans,
            text,
        } = self.inner.render_frame();
        TerminalFrame {
            x,
            y,
            offset,
            spans: spans.into(),
            text,
        }
    }
}
