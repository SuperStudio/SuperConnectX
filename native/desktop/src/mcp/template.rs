//! MCP 设备模板 JSON 导入。
use super::Result;
use crate::{err, is_smoke, measure_idle, profiles};
use serde_json::Value;
use std::fs;
use tauri::AppHandle;
use tauri_plugin_dialog::DialogExt;

pub(super) async fn import(app: AppHandle) -> Result<Option<Value>> {
    if is_smoke() || measure_idle() {
        return Ok(None);
    }
    tauri::async_runtime::spawn_blocking(move || {
        let Some(file) = app
            .dialog()
            .file()
            .add_filter("MCP JSON", &["json"])
            .blocking_pick_file()
        else {
            return Ok(None);
        };
        let reader = fs::File::open(file.into_path().map_err(err)?).map_err(err)?;
        serde_json::from_slice(&profiles::bounded(reader)?)
            .map(Some)
            .map_err(err)
    })
    .await
    .map_err(err)?
}
