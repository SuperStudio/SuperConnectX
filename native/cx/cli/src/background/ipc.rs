//! 本机会话的长度前缀 JSON 协议与请求错误映射。
use crate::problem;
use anyhow::Result;
use scx_core::wire::MAX_REPLY;
use serde_json::{json, Value};
#[cfg(all(test, unix))]
use std::os::unix::net::UnixListener;
#[cfg(unix)]
use std::os::unix::net::UnixStream;
use std::{
    io::{self, Read, Write},
    time::Duration,
};
#[cfg(all(test, windows))]
use uds_windows::UnixListener;
#[cfg(windows)]
use uds_windows::UnixStream;

pub(super) const TTL: Duration = Duration::from_secs(5);

// 长度前缀防止截断的请求被执行，也不允许对端指定无限分配。
pub(super) fn send(socket: &mut UnixStream, value: &Value) -> io::Result<()> {
    let data = serde_json::to_vec(value)?;
    socket.write_all(&(data.len() as u32).to_be_bytes())?;
    socket.write_all(&data)
}
pub(super) fn recv(socket: &mut UnixStream) -> io::Result<Value> {
    let mut n = [0; 4];
    socket.read_exact(&mut n)?;
    let n = u32::from_be_bytes(n) as usize;
    if n > MAX_REPLY * 2 {
        return Err(io::Error::other("消息超限"));
    }
    let mut buf = vec![0; n];
    socket.read_exact(&mut buf)?;
    Ok(serde_json::from_slice(&buf)?)
}
pub(super) fn call(socket: &mut UnixStream, cmd: Value) -> Result<Value> {
    send(socket, &json!({"version":1,"request":cmd}))?;
    let result = recv(socket)?;
    if let Some(message) = result["error"].as_str() {
        return Err(problem(
            result["status"].as_u64().unwrap_or(1) as u8,
            message,
        ));
    }
    Ok(result)
}

#[test]
fn local_protocol_round_trip() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("socket");
    let listener = UnixListener::bind(&path).unwrap();
    let mut sender = UnixStream::connect(path).unwrap();
    let (mut receiver, _) = listener.accept().unwrap();
    send(&mut sender, &json!({"version":1})).unwrap();
    assert_eq!(recv(&mut receiver).unwrap()["version"], 1);
    sender.write_all(&u32::MAX.to_be_bytes()).unwrap();
    assert!(recv(&mut receiver).is_err());
}
