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
    ensure!(
        info["id"] == id && matches!(info["owner"].as_str(), Some("cx" | "desktop")),
        "会话身份不符"
    );
    let port = Port {
        path: info["target"]
            .as_str()
            .ok_or_else(|| crate::problem(3, "无效的目标名称"))?
            .into(),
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
            pos: info["next"]
                .as_u64()
                .ok_or_else(|| crate::problem(3, "无效的会话游标"))?,
            partial: false,
            uncertain: false,
        },
    ))
}
impl Remote {
    pub fn acquire(&mut self) -> Result<()> {
        ensure!(
            call(&mut self.socket, json!("lease"))?["leased"] == true,
            "无效的会话占用回执"
        );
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
        // 回执不完整时仍可能已写入，保持 uncertain，不能把错误报告成零写入。
        let written = v["sent"]
            .as_u64()
            .filter(|&n| n <= data.len() as u64)
            .ok_or_else(|| io::Error::other("无效的写入计数"))? as usize;
        self.pos = v["next"]
            .as_u64()
            .filter(|&n| n >= self.pos)
            .ok_or_else(|| io::Error::other("无效的写入起点"))?;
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
        // 桌面写入前驱动队列可能尚有旧字节，边界在未来时不能把游标倒退到旧回复。
        let next = v["next"]
            .as_u64()
            .ok_or_else(|| io::Error::other("无效的会话游标"))?;
        let encoded = v["base64"]
            .as_str()
            .ok_or_else(|| io::Error::other("缺少接收内容"))?;
        if next <= self.pos && encoded.is_empty() {
            // 桌面套接字可立即返回空快照，短暂退让，避免空闲等待持续占满 CPU。
            std::thread::sleep(Duration::from_millis(5));
            return Err(io::ErrorKind::WouldBlock.into());
        }
        let n = STANDARD
            .decode_slice(encoded, buf)
            .map_err(io::Error::other)?;
        if next.checked_sub(self.pos) != Some(n as u64) {
            return Err(io::Error::other("接收位置与内容不符"));
        }
        self.pos = next;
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
