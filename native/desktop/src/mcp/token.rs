//! MCP 随机标识与固定令牌来源。
use super::Result;
use crate::err;

pub(crate) fn random_id() -> Result<String> {
    let mut data = [0u8; 32];
    getrandom::fill(&mut data).map_err(err)?;
    Ok(data.iter().map(|n| format!("{n:02x}")).collect())
}

// 固定令牌优先复用系统凭据库中的已有值；读取失败必须显式报错，不能静默换新导致客户端失联。
pub(super) fn fixed_token(entry: &keyring::Entry, rotate: bool) -> Result<String> {
    if !rotate {
        match entry.get_password() {
            Ok(token) if !token.is_empty() => return Ok(token),
            Ok(_) | Err(keyring::Error::NoEntry) => {}
            Err(e) => return Err(format!("无法读取系统凭据库：{e}")),
        }
    }
    let token = random_id()?;
    entry
        .set_password(&token)
        .map_err(|e| format!("无法保存到系统凭据库：{e}"))?;
    Ok(token)
}

// 令牌优先级：SCX_MCP_TOKEN 环境变量 → 每次启动随机 → 系统凭据库固定令牌。
// 外部环境变量由进程所有者管理，界面轮换必须失败并提示改环境变量，不能悄悄覆盖。
pub(super) fn resolve(
    app: &tauri::AppHandle,
    previous_refresh: bool,
    next_refresh: bool,
    forced: bool,
) -> Result<String> {
    if let Some(value) = std::env::var("SCX_MCP_TOKEN")
        .ok()
        .filter(|v| !v.is_empty())
    {
        if forced {
            return Err("令牌由 SCX_MCP_TOKEN 管理，请更改环境变量并重启".into());
        }
        if !value.bytes().all(|b| b.is_ascii_graphic()) {
            return Err("SCX_MCP_TOKEN 包含无效字符".into());
        }
        return Ok(value);
    }
    if next_refresh {
        return random_id();
    }
    // 从“重启刷新”切到固定令牌或显式轮换时重建旧值；否则沿用凭据库中的固定令牌。
    let entry = keyring::Entry::new(&app.config().identifier, "MCP").map_err(err)?;
    fixed_token(&entry, forced || previous_refresh)
}
