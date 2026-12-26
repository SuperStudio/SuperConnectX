// 串口设备枚举。仅隐藏回归模式允许使用父进程建立的伪串口，绝不枚举用户设备。
use super::Result;
use crate::{err, is_smoke, measure_idle};
use scx_core::ports::{AliasCache, Port, Scan};
use std::sync::Mutex;
use tauri::AppHandle;

#[tauri::command]
pub async fn serial_ports(app: AppHandle) -> Result<Scan> {
    tauri::async_runtime::spawn_blocking(move || {
        static CACHE: std::sync::LazyLock<Mutex<AliasCache>> =
            std::sync::LazyLock::new(Default::default);
        let ports = list()?;
        let dir = crate::profiles::directory(&app)?;
        let legacy = crate::desktop_ui::legacy_dir(&app)?;
        let mut cache = CACHE.lock().map_err(err)?;
        Ok(Scan::collect(
            ports,
            (!measure_idle()).then_some((&dir, &legacy)),
            !is_smoke() && !measure_idle(),
            &mut cache,
        ))
    })
    .await
    .map_err(err)?
}

pub(crate) fn list() -> Result<Vec<Port>> {
    if is_smoke() || measure_idle() {
        // 隐藏测试只能使用父进程建立的伪串口，绝不枚举用户设备。
        // 显式 loop 回放与 Windows CI 使用相同空列表。正常 Unix 回归仍必须校验父进程注入的 PTY。
        if is_smoke() && cfg!(unix) && std::env::var("SCX_LAB_LOOP").as_deref() != Ok("1") {
            let path = std::env::var("SCX_LAB_PTY").map_err(err)?;
            let prefix = if cfg!(target_os = "macos") {
                "/dev/ttys"
            } else {
                "/dev/pts/"
            };
            if !path
                .strip_prefix(prefix)
                .is_some_and(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()))
            {
                return Err("无效伪串口".into());
            }
            return Ok(vec![Port {
                path,
                ..Default::default()
            }]);
        }
        return Ok(vec![]);
    }
    scx_core::ports::system_ports()
}
