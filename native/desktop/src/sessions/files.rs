//! 日志打开、终端保存导出与覆盖保护。
//!
//! save_terminal 在发起时取分卷长度快照，导出只读取这些分卷并追加日志尾部；publish_export
//! 必须在持有会话表锁的情况下核对全部 SharedFiles，拒绝覆盖任何录制文件或活动日志，
//! 新目标用无覆盖提交，防止检查后恰好有人在同一路径上开始录制。
use super::state::Sessions;
use super::Result;
use crate::journal;
use crate::{err, is_smoke, measure_idle};
use std::io::{self, Write};
use std::path::Path;
use tauri::{AppHandle, State};
use tauri_plugin_dialog::DialogExt;

#[tauri::command]
pub async fn open_journal(state: State<'_, Sessions>, id: u32, folder: bool) -> Result<()> {
    if is_smoke() || measure_idle() {
        return Err("测试不打开系统应用".into());
    }
    let files = state
        .lock()
        .map_err(err)?
        .files
        .get(&id)
        .cloned()
        .ok_or("会话已关闭")?;
    let path = files
        .lock()
        .map_err(err)?
        .parts
        .last()
        .cloned()
        .ok_or("未开启日志存储")?;
    let target = if folder {
        path.parent().ok_or("目录无效")?
    } else {
        path.as_path()
    }
    .to_path_buf();
    open_path(target).await
}

// 仅供已验证的日志文件及应用固定目录调用，前端不能传入任意文件或命令。
pub(crate) async fn open_path(target: std::path::PathBuf) -> Result<()> {
    #[cfg(target_os = "macos")]
    let program = "open";
    #[cfg(target_os = "windows")]
    let program = "explorer.exe";
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    let program = "xdg-open";
    tauri::async_runtime::spawn_blocking(move || {
        std::process::Command::new(program)
            .arg(target)
            .status()
            .map_err(err)
    })
    .await
    .map_err(err)??;
    Ok(())
}

// 已存在的文件先核对身份并拒绝替换任何会话的源文件。新目标用无覆盖提交，
// 防止检查后恰好有人在同一路径上开始录制。
pub(super) fn publish_export(
    state: &Sessions,
    tmp: tempfile::NamedTempFile,
    path: &Path,
) -> Result<()> {
    tmp.as_file().sync_all().map_err(err)?;
    let registry = state.lock().map_err(err)?;
    if path.try_exists().map_err(err)? {
        for files in registry.files.values() {
            if files.lock().map_err(err)?.protects(path).map_err(err)? {
                return Err("另存为不能覆盖录制文件或会话日志，请选择其他文件".into());
            }
        }
        tmp.persist(path).map_err(err)?;
    } else {
        tmp.persist_noclobber(path).map_err(err)?;
    }
    Ok(())
}

#[tauri::command]
pub async fn save_terminal(
    app: AppHandle,
    state: State<'_, Sessions>,
    id: u32,
    snapshot: Option<bool>,
    hours: Option<u32>,
) -> Result<bool> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let (files, screen) = {
            let registry = state.lock().map_err(err)?;
            (
                registry.files.get(&id).cloned().ok_or("会话已关闭")?,
                registry.active.get(&id).map(|c| c.screen.clone()),
            )
        };
        let full = !snapshot.unwrap_or(false) && !files.lock().map_err(err)?.parts.is_empty();
        let name = if full { "session.log" } else { "terminal.txt" };
        let path = if is_smoke() {
            crate::profiles::directory(&app)?.join(name)
        } else {
            let Some(file) = app.dialog().file().set_file_name(name).blocking_save_file() else {
                return Ok(false);
            };
            file.into_path().map_err(err)?
        };
        let mut tmp =
            tempfile::NamedTempFile::new_in(path.parent().ok_or("保存目录无效")?).map_err(err)?;
        if full {
            let (parts, tail, skip) = {
                let mut guard = screen
                    .as_ref()
                    .map(|s| s.state.lock().map_err(err))
                    .transpose()?;
                let tail = match guard.as_mut().and_then(|view| view.journal.as_mut()) {
                    Some(j) => j.snapshot_tail().map_err(err)?,
                    None => String::new(),
                };
                let files = files.lock().map_err(err)?;
                let parts = files
                    .parts
                    .iter()
                    .map(|p| Ok((p.clone(), p.metadata()?.len())))
                    .collect::<io::Result<Vec<_>>>()
                    .map_err(err)?;
                (
                    parts,
                    tail,
                    files.skip(hours.unwrap_or(0), chrono::Utc::now().timestamp()),
                )
            };
            journal::export(&parts, &mut tmp, skip).map_err(err)?;
            tmp.write_all(tail.as_bytes()).map_err(err)?;
        } else {
            let screen = screen.ok_or("终端已断开，无法取得屏幕快照")?;
            let text = screen.state.lock().map_err(err)?.grid.text(-1, -1);
            tmp.write_all(text.as_bytes()).map_err(err)?;
        }
        publish_export(&state, tmp, &path).map(|_| true)
    })
    .await
    .map_err(err)?
}
