//! 本机会话错误映射。长度前缀和协议版本由共享库维护。
use crate::problem;
use anyhow::Result;
pub(super) use scx_core::local::{recv, send, TTL};
use serde_json::Value;
#[cfg(unix)]
use std::os::unix::net::UnixStream;
#[cfg(windows)]
use uds_windows::UnixStream;

pub(super) fn call(socket: &mut UnixStream, cmd: Value) -> Result<Value> {
    let result = scx_core::local::request(socket, cmd)?;
    if let Some(message) = result["error"].as_str() {
        return Err(problem(
            result["status"].as_u64().unwrap_or(1) as u8,
            message,
        ));
    }
    Ok(result)
}
