//! 远端会话的 Link/Read 适配与等待命令。
use super::{
    ipc::call,
    runtime::{channel, runtime},
};
use crate::{
    args::Request,
    device::Target,
    request::{Frame, Plan},
};
use anyhow::{ensure, Result};
use base64::{engine::general_purpose::STANDARD, Engine};
use scx_core::{ports::Port, session::Link};
use serde_json::json;
#[cfg(unix)]
use std::os::unix::net::UnixStream;
use std::{
    io::{self, Read},
    path::PathBuf,
    time::Duration,
};
#[cfg(windows)]
use uds_windows::UnixStream;

pub struct Remote {
    socket: UnixStream,
    pos: u64,
    partial: bool,
    uncertain: bool,
}
pub fn connect(root: Option<PathBuf>, id: &str) -> Result<(Target, Remote)> {
    let dir = runtime(root, false)?;
    let mut socket = channel(&dir, id)?;
    let info = call(&mut socket, json!("info"))?;
    ensure!(info["id"] == id && info["owner"] == "cx", "会话身份不符");
    let port = Port {
        path: info["target"].as_str().unwrap().into(),
        ..Default::default()
    };
    let target = Target {
        dir,
        port,
        prefs: serde_json::from_value(info["settings"].clone())?,
        source: "session",
    };
    Ok((
        target,
        Remote {
            socket,
            pos: info["next"].as_u64().unwrap(),
            partial: false,
            uncertain: false,
        },
    ))
}
impl Remote {
    pub fn acquire(&mut self) -> Result<()> {
        call(&mut self.socket, json!("lease"))?;
        Ok(())
    }
}
impl Link for Remote {
    fn uncertain(&self) -> bool {
        self.uncertain
    }
    fn pending(&self) -> io::Result<u32> {
        Ok(0)
    }
    fn send_part(&mut self, data: &[u8]) -> io::Result<usize> {
        if self.partial {
            return Err(io::Error::other("未完整写入"));
        }
        self.uncertain = true;
        let v = call(&mut self.socket, json!({"send":STANDARD.encode(data)}))
            .map_err(io::Error::other)?;
        self.pos = v["next"].as_u64().unwrap();
        let written = v["sent"].as_u64().unwrap() as usize;
        self.uncertain = false;
        self.partial = written < data.len();
        Ok(written)
    }
}
impl Read for Remote {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        let v = call(
            &mut self.socket,
            json!({"offset":self.pos,"limit":buf.len()}),
        )
        .map_err(io::Error::other)?;
        if v["lost"] != 0 {
            return Err(io::Error::other("会话缓冲已滚动"));
        }
        self.pos = v["next"].as_u64().unwrap();
        let n = STANDARD
            .decode_slice(v["base64"].as_str().unwrap(), buf)
            .map_err(io::Error::other)?;
        if n == 0 {
            return Err(io::ErrorKind::WouldBlock.into());
        }
        Ok(n)
    }
}
pub fn wait(root: Option<PathBuf>, id: &str, request: Request, json: bool) -> Result<u8> {
    let (target, mut link) = connect(root, id)?;
    Plan {
        requested: id,
        steps: vec![Frame {
            condition: None,
            bytes: vec![],
            detail: json!({}),
            delay: Duration::ZERO,
        }],
        count: 1,
        group: false,
        raw: false,
        json,
        dry: false,
        request,
    }
    .connected(target, &mut link)
}
