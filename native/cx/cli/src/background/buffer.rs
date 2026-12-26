//! 有界接收缓冲、偏移快照与录制写入；慢客户端不会阻塞串口采集。
use anyhow::Result;
use scx_core::local::RxWindow;
use scx_core::serial::driver::Device;
#[cfg(test)]
use scx_core::wire::MAX_REPLY;
use serde_json::{json, Value};
use std::{
    fs::File,
    io::{self, Read, Write},
};

#[derive(Default)]
pub(super) struct Buffer {
    pub(super) rx: RxWindow,
    pub(super) record: Option<(File, String, u64)>,
    pub(super) failure: Option<String>,
}
impl Buffer {
    pub(super) fn append(&mut self, bytes: &[u8]) {
        self.rx.append(bytes);
        if let Some((file, path, count)) = &mut self.record {
            // 写入失败后关闭录制句柄并保留已确认字节数，由 info 快照和 stop 上报。
            if let Err(e) = file.write_all(bytes) {
                self.failure = Some(format!("{path} 已确认 {count} 字节，录制失败 {e}"));
                self.record = None;
            } else {
                *count += bytes.len() as u64;
            }
        }
    }
    pub(super) fn snapshot(&self, offset: u64, max: usize, line_encoding: Option<&str>) -> Value {
        let mut row = self.rx.snapshot(offset, max, line_encoding);
        row["recordError"] = json!(self.failure);
        row
    }
    pub(super) fn receive(&mut self, port: &mut Device, limit: usize) -> Result<()> {
        let mut bytes = [0; 4096];
        match port.read(&mut bytes[..limit.min(4096)]) {
            Ok(0) => anyhow::bail!("设备已断开"),
            Ok(n) => self.append(&bytes[..n]),
            Err(e)
                if matches!(
                    e.kind(),
                    io::ErrorKind::TimedOut
                        | io::ErrorKind::Interrupted
                        | io::ErrorKind::WouldBlock
                ) => {}
            Err(e) => return Err(e.into()),
        }
        Ok(())
    }
}

#[test]
fn slow_reader_sees_lost_bytes() {
    let mut b = Buffer::default();
    b.append(&vec![42; MAX_REPLY]);
    b.append(b"new");
    let row = b.snapshot(0, 2, None);
    assert_eq!(row["next"], 5);
    assert_eq!(row["lost"], 3);
    assert_eq!(b.snapshot(MAX_REPLY as u64, 3, None)["base64"], "bmV3");
    assert!(!super::runtime::valid_id("../S123"));
}
