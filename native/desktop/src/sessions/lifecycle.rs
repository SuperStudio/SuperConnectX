//! 会话关闭、失败查询、文件记录移除与关窗确认。
//!
//! shutdown 从 Registry 摘除连接后逐个等待 worker 排空并刷盘 Journal，全程不持有会话
//! 表锁，避免阻塞其他连接。只有关闭后才由 forget_session 移除文件记录，防止导出保护
//! 与关闭流程竞争同一 SharedFiles。
use super::state::Sessions;
use super::transport::Connection;
use super::Result;
use crate::err;
use std::sync::atomic::Ordering;
use tauri::State;
use tauri_plugin_dialog::DialogExt;

pub fn shutdown(state: &Sessions, id: Option<u32>) -> Result<()> {
    // 先从表中摘除，再等待线程排空，关闭一路不会阻塞其他连接。
    let connections = {
        let mut slot = state.lock().map_err(err)?;
        match id {
            Some(key) => vec![slot.active.remove(&key).ok_or("连接已失效")?],
            None => {
                slot.stopped = true;
                slot.active.drain().map(|(_, c)| c).collect()
            }
        }
    };
    let mut result = Ok(());
    for c in connections {
        if let Err(e) = finish(c) {
            result = Err(e)
        }
    }
    result
}

fn finish(c: Connection) -> Result<()> {
    // 先关闭发送端，等待读线程处理完队列并刷盘，再允许重新打开同一端口。
    {
        let mut screen = c.screen.state.lock().map_err(err)?;
        screen.cli_share = None;
        screen.revision += 1;
    }
    c.screen.notify();
    drop(c.sender);
    c.worker
        .join()
        .map_err(|_| "连接线程异常退出")?
        .map_err(err)?;
    if let Some(dir) = c.sample {
        if std::fs::read(dir.path().join("rx.log")).map_err(err)? != expected_recording().as_bytes()
        {
            return Err("录制数据不一致".into());
        }
    }
    Ok(())
}

// 与前端分别生成带批次号的期望数据，可发现整批丢失、重复和乱序。
fn expected_recording() -> String {
    (0..16)
        .map(|batch| format!("\x1b[32m串口🚀{batch}\x1b[0m\r\n").repeat(128))
        .collect()
}

#[tauri::command]
pub async fn session_close(state: State<'_, Sessions>, id: u32) -> Result<()> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = crate::upgrade::ACTIVITY
            .try_read()
            .map_err(|_| "正在安装升级")?;
        shutdown(&state, Some(id))
    })
    .await
    .map_err(err)?
}

#[derive(serde::Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum SessionEvent {
    Rotated {
        id: u32,
    },
    Failed {
        id: u32,
        reason: String,
        log_failed: bool,
    },
}

// 沿用后台异常轮询，不拉帧。分卷登记期间跳过本轮，避免持有连接表锁等待磁盘。
#[tauri::command]
pub fn session_events(state: State<'_, Sessions>) -> Result<Vec<SessionEvent>> {
    let registry = state.lock().map_err(err)?;
    let mut events = Vec::new();
    for (&id, c) in &registry.active {
        if let Some(mut files) = registry.files.get(&id).and_then(|f| f.try_lock().ok()) {
            if files.take_rotation() {
                events.push(SessionEvent::Rotated { id });
            }
        }
        if c.worker.is_finished() {
            let screen = c.screen.state.lock().map_err(err)?;
            let log_failed = screen.log_failed;
            let reason = screen.error.clone().unwrap_or_else(|| "连接已断开".into());
            events.push(SessionEvent::Failed {
                id,
                reason,
                log_failed,
            });
        }
    }
    Ok(events)
}

#[tauri::command]
pub fn forget_session(state: State<'_, Sessions>, id: u32) -> Result<()> {
    let mut registry = state.lock().map_err(err)?;
    if !registry.active.contains_key(&id) {
        registry.files.remove(&id);
    }
    Ok(())
}

// 系统标题栏和快捷键共用关窗确认。只有用户确认后才断开，并在销毁窗口前报告刷盘失败。
pub fn request_close(window: &tauri::Window) -> bool {
    use tauri::Manager;
    use tauri_plugin_dialog::MessageDialogButtons;
    static ASKING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
    let sessions = window.state::<Sessions>().inner().clone();
    let active = sessions.lock().is_ok_and(|s| !s.active.is_empty());
    let ftp = window.state::<crate::ftp::Client>();
    let transferring = ftp.try_lock().map_or(true, |f| f.is_some());
    if !active
        && !transferring
        && !crate::ftp_server::active(window.state::<crate::ftp_server::Host>().inner())
    {
        return false;
    }
    if ASKING.swap(true, Ordering::SeqCst) {
        return true;
    }
    let w = window.clone();
    let close = move |confirmed: bool| {
        if !confirmed {
            ASKING.store(false, Ordering::SeqCst);
            return;
        }
        tauri::async_runtime::spawn_blocking(move || {
            if let Err(error) = shutdown(&sessions, None) {
                w.dialog()
                    .message(format!("关闭连接或写入日志失败：{error}"))
                    .show(move |_| {
                        let _ = w.destroy();
                    });
            } else {
                let _ = w.destroy();
            }
        });
    };
    if crate::settings::CONFIRM_CLOSE.load(Ordering::Relaxed) {
        window
            .dialog()
            .message("仍有活动连接或文件传输，退出将断开连接。确定退出？")
            .buttons(MessageDialogButtons::OkCancel)
            .show(close);
    } else {
        close(true)
    }
    true
}
