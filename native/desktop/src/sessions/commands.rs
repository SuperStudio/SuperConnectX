//! 会话交互命令：参数切换、发送、MCP 读取/等待、最近字节、帧、查找与视图操作。
//!
//! 发送和参数切换在 Connection::order 下串行进入同一队列（transport.rs），确保半包
//! 期间不切换编码/速率；读帧和查找只短暂持有目标会话的 Screen 锁，不阻塞其他连接。
use super::screen::Frame;
use super::state::{current, Sessions};
use super::transport::{Packet, Work};
use super::Result;
use crate::err;
use crate::serial::Update;
use std::{
    sync::mpsc,
    time::{Duration, Instant},
};
use tauri::State;

#[tauri::command]
pub async fn session_serial(state: State<'_, Sessions>, id: u32, update: Update) -> Result<()> {
    let order = current(&state, id, |c| Ok(c.order.clone()))?;
    let _guard = order.lock().await;
    let (done, ack) = tokio::sync::oneshot::channel();
    current(&state, id, |c| {
        c.sender
            .try_send(Work::Configure(update, done))
            .map_err(err)
    })?;
    // 等驱动返回后才允许后续文本按新编码入队。失败时继续用原连接，不重开端口。
    ack.await.map_err(|_| "连接已关闭，参数未生效".to_owned())?
}

#[tauri::command]
pub async fn session_send(
    state: State<'_, Sessions>,
    id: u32,
    data: Option<Vec<u8>>,
    text: Option<String>,
    direct: Option<bool>,
) -> Result<bool> {
    let order = current(&state, id, |c| Ok(c.order.clone()))?;
    let guard = order.lock().await;
    let data = match (data, text.as_deref()) {
        (Some(bytes), None) => bytes,
        (None, Some(text)) if text.len() <= 65536 => current(&state, id, |c| {
            c.screen.state.lock().map_err(err)?.codec.encode(text)
        })?,
        _ => return Err("请提供文本或字节数据".into()),
    };
    if data.is_empty() || data.len() > 16384 {
        return Err("每次发送 1 至 16384 字节".into());
    }
    let (done, ack) = tokio::sync::oneshot::channel();
    current(&state, id, |c| {
        c.sender
            .try_send(Work::Send(Packet {
                data,
                text,
                done,
                direct: direct.unwrap_or(false),
            }))
            .map_err(err)
    })?;
    drop(guard);
    ack.await
        .map_err(|_| "写入失败，请检查连接状态".to_string())
}

#[tauri::command]
pub fn mcp_read(
    state: State<'_, Sessions>,
    id: u32,
    max_lines: usize,
    max_bytes: usize,
) -> Result<(Vec<String>, bool)> {
    let display = current(&state, id, |c| Ok(c.screen.clone()))?;
    let screen = display.state.lock().map_err(err)?;
    let lines = max_lines.clamp(1, 10000);
    let bytes = max_bytes.clamp(1, 1024 * 1024);
    Ok(if let Some(j) = &screen.journal {
        j.tail(lines, bytes)
    } else {
        screen.grid.tail(lines, bytes)
    })
}

#[tauri::command]
pub async fn mcp_wait(
    state: State<'_, Sessions>,
    id: u32,
    text: Option<String>,
    data: Option<Vec<u8>>,
    pattern: String,
    regex: bool,
    timeout_ms: u64,
) -> Result<(Option<usize>, String)> {
    if pattern.is_empty() || pattern.len() > 2048 {
        return Err("应答匹配条件无效".into());
    }
    let expr = if regex {
        pattern
    } else {
        regex::escape(&pattern)
    };
    let matcher = regex::RegexBuilder::new(&expr)
        .size_limit(1024 * 1024)
        .build()
        .map_err(err)?;
    let display = current(&state, id, |c| Ok(c.screen.clone()))?;
    let (tx, rx) = mpsc::sync_channel(32);
    {
        let mut screen = display.state.lock().map_err(err)?;
        if screen.mcp_waiting {
            return Err("已有命令等待应答".into());
        }
        screen.mcp_waiting = true;
        screen.mcp_reply = Some(tx);
    }
    // 先订阅再发送，防止回环设备在写回执之前就返回结果。旧日志和本地发送回显不会命中。
    let result = async {
        session_send(state, id, data, text, None).await?;
        tauri::async_runtime::spawn_blocking(move || {
            let deadline = Instant::now() + Duration::from_millis(timeout_ms.clamp(1, 120000));
            let mut bytes = Vec::new();
            while let Some(wait) = deadline.checked_duration_since(Instant::now()) {
                match rx.recv_timeout(wait) {
                    Ok(data) => bytes.extend(data),
                    Err(mpsc::RecvTimeoutError::Timeout) => break,
                    Err(_) => return Err("会话结束或应答队列已满".to_owned()),
                }
                if bytes.len() > 65536 {
                    return Err("应答超过 64 KiB".to_owned());
                }
                let text = String::from_utf8_lossy(&bytes);
                if let Some(hit) = matcher.find(&text) {
                    let row = text.as_bytes()[..hit.start()]
                        .iter()
                        .filter(|&&n| n == b'\n')
                        .count();
                    return Ok((Some(row), text.into_owned()));
                }
            }
            Ok((None, String::from_utf8_lossy(&bytes).into_owned()))
        })
        .await
        .map_err(err)?
    }
    .await;
    let mut screen = display.state.lock().map_err(err)?;
    screen.mcp_reply = None;
    screen.mcp_waiting = false;
    result
}

#[tauri::command]
pub fn session_recent(state: State<'_, Sessions>, id: u32) -> Result<Vec<u8>> {
    let display = current(&state, id, |c| Ok(c.screen.clone()))?;
    let screen = display.state.lock().map_err(err)?;
    Ok(screen
        .recent
        .as_ref()
        .ok_or("仅串口支持接收快照")?
        .iter()
        .copied()
        .collect())
}

#[tauri::command]
pub async fn session_frame(
    state: State<'_, Sessions>,
    id: u32,
    seen: u64,
    wait: bool,
    after: Option<u64>,
) -> Result<Option<Frame>> {
    let screen = current(&state, id, |c| Ok(c.screen.clone()))?;
    tauri::async_runtime::spawn_blocking(move || screen.snapshot(seen, wait, after))
        .await
        .map_err(err)?
}

// 搜索只锁目标会话，其他设备的收发和断开操作不必等待。
#[tauri::command]
pub async fn session_find(
    state: State<'_, Sessions>,
    id: u32,
    query: String,
    sensitive: bool,
    index: i32,
    whole: Option<bool>,
    pattern: Option<bool>,
) -> Result<(usize, usize)> {
    let screen = current(&state, id, |c| Ok(c.screen.clone()))?;
    tauri::async_runtime::spawn_blocking(move || {
        let mut s = screen.state.lock().map_err(err)?;
        let result = s.grid.find_with(
            &query,
            sensitive,
            index,
            whole.unwrap_or(false),
            pattern.unwrap_or(false),
        );
        screen.mark_changed(&mut s);
        result
    })
    .await
    .map_err(err)?
}

#[tauri::command]
pub async fn session_view(
    state: State<'_, Sessions>,
    id: u32,
    action: String,
    cols: u32,
    rows: u32,
    delta: i32,
) -> Result<()> {
    current(&state, id, |c| {
        let mut s = c.screen.state.lock().map_err(err)?;
        match action.as_str() {
            "resize" => s.grid.resize(cols, rows),
            "scroll" => s.grid.scroll(delta),
            "clear" => {
                s.grid.clear();
                if let Some(window) = &mut s.recent {
                    window.clear();
                }
                if let Some(j) = &mut s.journal {
                    j.clear().map_err(err)?;
                }
            }
            "interactive" => {
                if let Some(j) = &mut s.journal {
                    j.interactive(delta != 0).map_err(err)?;
                }
            }
            "timestamp" => {
                if let Some(j) = &mut s.journal {
                    j.timestamp(delta != 0)
                }
            }
            "show_log" => s
                .journal
                .as_mut()
                .ok_or("未启用串口日志")?
                .show_log(delta != 0),
            "rotate" => s
                .journal
                .as_mut()
                .ok_or("未启用串口日志")?
                .rotate()
                .map_err(err)?,
            "wrap" => s.grid.set_wrap(delta != 0),
            _ => return Err("未知终端操作".into()),
        }
        c.screen.mark_changed(&mut s);
        Ok(())
    })
}
