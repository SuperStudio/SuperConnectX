//! 桌面和 CLI 共用的本机会话协议。只访问当前账户与配置目录对应的本地套接字。
use crate::wire::MAX_REPLY;
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};
use std::{
    collections::VecDeque,
    io::{self, Read, Write},
    time::Duration,
};
mod share;
use anyhow::{ensure, Result};
pub use share::{Share, Writer};
#[cfg(unix)]
use std::os::unix::{
    fs::{DirBuilderExt, MetadataExt},
    net::{UnixListener, UnixStream},
};
use std::{
    fs,
    hash::{DefaultHasher, Hash, Hasher},
    path::{Path, PathBuf},
};
#[cfg(windows)]
use uds_windows::{UnixListener, UnixStream};

pub fn runtime(root: &Path, create: bool) -> Result<PathBuf> {
    let path = std::path::absolute(root)?;
    let mut hash = DefaultHasher::new();
    path.canonicalize().unwrap_or(path).hash(&mut hash);
    runtime_dir(hash.finish(), create)
}
#[cfg(windows)]
fn runtime_dir(hash: u64, create: bool) -> Result<PathBuf> {
    // Windows 使用当前用户的 LocalAppData 权限，拒绝重解析点及公共临时目录回退。
    use std::os::windows::fs::MetadataExt;
    let dir = dirs::data_local_dir()
        .ok_or_else(|| anyhow::anyhow!("找不到用户本地目录"))?
        .join(format!("cx-{hash:016x}"));
    if create {
        fs::create_dir_all(&dir)?;
    }
    if let Ok(m) = dir.symlink_metadata() {
        ensure!(
            m.is_dir() && m.file_attributes() & 0x400 == 0,
            "会话目录无效"
        );
    }
    Ok(dir)
}
#[cfg(unix)]
fn runtime_dir(hash: u64, create: bool) -> Result<PathBuf> {
    let uid = rustix::process::geteuid().as_raw();
    let dir = PathBuf::from(format!("/tmp/cx-{uid}-{hash:016x}"));
    if create {
        if let Err(e) = fs::DirBuilder::new().mode(0o700).create(&dir) {
            if e.kind() != std::io::ErrorKind::AlreadyExists {
                return Err(e.into());
            }
        }
    }
    if let Ok(m) = dir.symlink_metadata() {
        // 只接受当前用户所有且组/其他用户无权限的目录，防止伪造会话套接字。
        ensure!(
            m.is_dir() && m.uid() == uid && m.mode() & 0o077 == 0,
            "会话目录权限无效"
        );
    } else if create {
        anyhow::bail!("会话目录不可用");
    }
    Ok(dir)
}
pub fn valid_id(id: &str) -> bool {
    id.len() == 21 && id.starts_with('S') && id.bytes().all(|b| b.is_ascii_alphanumeric())
}
pub fn channel(dir: &Path, id: &str) -> Result<UnixStream> {
    if !valid_id(id) {
        anyhow::bail!("无效会话 ID");
    }
    let socket = UnixStream::connect(dir.join(id).join("owner"))
        .map_err(|_| anyhow::anyhow!("会话已结束或不存在"))?;
    socket.set_read_timeout(Some(TTL))?;
    socket.set_write_timeout(Some(TTL))?;
    Ok(socket)
}
pub const TTL: Duration = Duration::from_secs(5);

// 长度前缀防止截断的请求被执行，也不允许对端指定无限分配。
pub fn send(socket: &mut UnixStream, value: &Value) -> io::Result<()> {
    let data = serde_json::to_vec(value)?;
    socket.write_all(&(data.len() as u32).to_be_bytes())?;
    socket.write_all(&data)
}
pub fn recv(socket: &mut UnixStream) -> io::Result<Value> {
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

/// 接收位置只随原始字节递增。每个读者独立按字节补齐，慢读者看见缺口，其他读者不受影响。
#[derive(Default)]
pub struct RxWindow {
    data: VecDeque<u8>,
    // 只记录窗口前两个字节是否为行尾或零字节，足以判断 UTF-16 边界，不保留清屏前的正文。
    before: [Option<u8>; 2],
    pub end: u64,
}
impl RxWindow {
    pub fn append(&mut self, bytes: &[u8]) {
        self.end += bytes.len() as u64;
        self.data.extend(bytes);
        self.discard(self.data.len().saturating_sub(MAX_REPLY));
    }

    fn discard(&mut self, count: usize) {
        for i in count.saturating_sub(2)..count {
            let marker = match self.data[i] {
                b @ (0 | b'\n' | b'\r') => Some(b),
                _ => None,
            };
            self.before = [self.before[1], marker];
        }
        self.data.drain(..count);
    }

    fn previous_eol(&self, encoding: &str) -> Option<char> {
        // 奇数字节处截断 UTF-16 时，解码器会跳过窗口首字节。它可能正好补全上一个换行。
        let start = self.end - self.data.len() as u64;
        let pair = if start % 2 == 1 {
            [self.before[1], self.data.front().copied()]
        } else {
            self.before
        };
        let byte = match encoding {
            "utf16le" => pair[0].filter(|_| pair[1] == Some(0)),
            "utf16be" => pair[1].filter(|_| pair[0] == Some(0)),
            _ => self.before[1],
        };
        byte.filter(|b| matches!(b, b'\r' | b'\n')).map(char::from)
    }

    pub fn snapshot(&self, offset: u64, max: usize, line_encoding: Option<&str>) -> Value {
        let start = self.end - self.data.len() as u64;
        let pos = offset.clamp(start, self.end);
        let chunk: Vec<u8> = self
            .data
            .iter()
            .skip((pos - start) as usize)
            .take(max)
            .copied()
            .collect();
        let mut row = json!({"base64":STANDARD.encode(&chunk),"next":pos+chunk.len() as u64,"lost":start.saturating_sub(offset),"recordError":null});
        // 仪表盘按需获取行界。普通日志读取仍保持原有的字节游标和回复格式。
        if pos == start && start > 0 {
            if let Some(eol) = line_encoding.and_then(|enc| self.previous_eol(enc)) {
                row["previousEol"] = json!(eol);
            }
        }
        row
    }
}

pub fn request(socket: &mut UnixStream, command: Value) -> Result<Value> {
    send(socket, &json!({"version":1,"request":command}))?;
    Ok(recv(socket)?)
}

fn identify(dir: &Path, id: &str) -> Result<(UnixStream, Value)> {
    let mut socket = channel(dir, id)?;
    let info = request(&mut socket, json!("info"))?;
    ensure!(
        info["id"] == id
            && matches!(info["owner"].as_str(), Some("cx" | "desktop"))
            && info["next"].is_u64()
            && info["target"].is_string(),
        "会话身份不符"
    );
    Ok((socket, info))
}

pub fn list(dir: &Path) -> Result<Vec<Value>> {
    let mut rows = vec![];
    if dir.try_exists()? {
        for entry in fs::read_dir(dir)? {
            let id = entry?.file_name().to_string_lossy().into_owned();
            // 进程被强制终止时可能留下目录。只列出能返回同一个随机 ID 的活动会话。
            if let Ok((_, info)) = identify(dir, &id) {
                rows.push(info);
            }
        }
    }
    rows.sort_by(|a, b| a["id"].as_str().cmp(&b["id"].as_str()));
    Ok(rows)
}

/// 每次刷新从同一条套接字确认身份并读数据。旧 ID 失效后不能按相同串口路径自动寻找新会话。
pub fn read_background(dir: &Path, id: &str, offset: u64) -> Result<Value> {
    let (mut socket, info) = identify(dir, id)?;
    ensure!(info["owner"] == "cx", "请选择 CLI 后台会话");
    ensure!(
        info["next"].as_u64().is_some_and(|n| n >= offset),
        "接收位置已失效"
    );
    let window = read_window(&mut socket, offset, None)?;
    Ok(json!({"base64":STANDARD.encode(window.bytes),"next":window.next,"lost":window.lost}))
}

struct WindowRead {
    bytes: Vec<u8>,
    next: u64,
    lost: u64,
    #[cfg(feature = "instruments")]
    previous_eol: Option<char>,
}

fn read_window(socket: &mut UnixStream, offset: u64, encoding: Option<&str>) -> Result<WindowRead> {
    let mut query = json!({"offset":offset,"limit":MAX_REPLY});
    if let Some(encoding) = encoding {
        query["lineEncoding"] = json!(encoding);
    }
    let row = request(socket, query)?;
    let next = row["next"]
        .as_u64()
        .ok_or_else(|| anyhow::anyhow!("接收位置无效"))?;
    let lost = row["lost"]
        .as_u64()
        .ok_or_else(|| anyhow::anyhow!("缺失长度无效"))?;
    let data = row["base64"]
        .as_str()
        .ok_or_else(|| anyhow::anyhow!("接收内容无效"))?;
    let bytes = STANDARD.decode(data)?;
    let size = bytes.len();
    ensure!(
        size <= MAX_REPLY
            && next.checked_sub(lost).and_then(|n| n.checked_sub(offset)) == Some(size as u64),
        "接收数据长度与位置不符"
    );
    Ok(WindowRead {
        bytes,
        next,
        lost,
        #[cfg(feature = "instruments")]
        previous_eol: match row["previousEol"].as_str() {
            Some("\r") => Some('\r'),
            Some("\n") => Some('\n'),
            _ => None,
        },
    })
}

#[cfg(feature = "instruments")]
pub fn dashboard(dir: &Path, id: &str, template: &crate::log_template::Template) -> Result<Value> {
    // 只发 info 和 offset 读取。清屏、休眠或慢读都不能回落到直接开串口或取得写租约。
    let (mut socket, info) = identify(dir, id)?;
    let mut params: crate::serial::Params = serde_json::from_value(info["settings"].clone())?;
    params.hex_display_mode = false;
    let window = read_window(&mut socket, 0, Some(&params.encoding))?;
    let text = complete_lines(&params, &window.bytes, window.lost, window.previous_eol)?;
    let mut data = crate::diagnostics::dashboard(&[text], template).map_err(anyhow::Error::msg)?;
    data["window"] = json!({"next":window.next,"lost":window.lost});
    Ok(data)
}

#[cfg(feature = "instruments")]
fn complete_lines(
    params: &crate::serial::Params,
    bytes: &[u8],
    lost: u64,
    previous_eol: Option<char>,
) -> Result<String> {
    // 先对齐 UTF-16 码元。已知上一行完整时保留新行，旧版会话未提供边界时仍丢弃疑似残段。
    // 末行等 CR/LF 到达再参与统计，避免把尚未收完的数值判为低值告警。
    let skip =
        usize::from(matches!(params.encoding.as_str(), "utf16le" | "utf16be") && lost % 2 == 1);
    let mut codec = crate::serial::Codec::new(params).map_err(anyhow::Error::msg)?;
    let decoded = String::from_utf8_lossy(codec.display(bytes.get(skip..).unwrap_or_default()));
    let visible = if lost > 0 && previous_eol == Some('\r') {
        decoded.strip_prefix('\n').unwrap_or(&decoded)
    } else {
        &decoded
    };
    let lines = visible.replace("\r\n", "\n").replace('\r', "\n");
    let full = if lost > 0 && previous_eol.is_none() {
        lines.split_once('\n').map_or("", |(_, rest)| rest)
    } else {
        &lines
    };
    Ok(full.rfind('\n').map_or("", |n| &full[..=n]).to_owned())
}

#[test]
#[cfg(feature = "instruments")]
fn dashboard_only_uses_complete_lines_after_rollover() {
    use crate::serial::Params;
    let text = complete_lines(&Params::default(), b"temp=3\r\nok\rtemp=1", 0, None).unwrap();
    assert_eq!(text, "temp=3\nok\n");
    assert_eq!(
        complete_lines(&Params::default(), b"temp=2\nn=1\r\n", 4, None).unwrap(),
        "n=1\n"
    );
    let data: Vec<_> = "x=9\nx=5\nx="
        .encode_utf16()
        .flat_map(u16::to_le_bytes)
        .collect();
    let params = Params {
        encoding: "utf16le".into(),
        ..Params::default()
    };
    assert_eq!(
        complete_lines(&params, &data[1..], 1, None).unwrap(),
        "x=5\n"
    );
    assert_eq!(complete_lines(&params, &[], 3, None).unwrap(), "");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn window_marks_only_confirmed_line_endings_for_each_encoding() {
        for (encoding, other, eol) in [
            ("utf16le", "utf16be", [b'\n', 0]),
            ("utf16be", "utf16le", [0, b'\n']),
        ] {
            let mut window = RxWindow::default();
            window.append(&eol);
            window.discard(1);
            assert_eq!(window.previous_eol(encoding), Some('\n'));
            assert_eq!(window.previous_eol(other), None);
            window.discard(1);
            window.append(b"ab");
            assert_eq!(window.snapshot(0, 2, Some(encoding))["previousEol"], "\n");
            assert!(window.snapshot(0, 2, None).get("previousEol").is_none());
            assert!(window
                .snapshot(3, 2, Some(encoding))
                .get("previousEol")
                .is_none());
        }
        let mut window = RxWindow::default();
        window.append(b"\nx");
        window.discard(2);
        assert_eq!(window.previous_eol("utf16le"), None);
        assert_eq!(window.previous_eol("utf8"), None);
    }

    #[test]
    fn only_matching_owner_and_cursor_are_accepted() {
        let root = tempfile::tempdir().unwrap();
        let id = "S12345678901234567890";
        let dir = root.path().join(id);
        fs::create_dir(&dir).unwrap();
        let listener = UnixListener::bind(dir.join("owner")).unwrap();
        let worker = std::thread::spawn(move || {
            for (name, end) in [("wrong", 0), (id, 8), (id, 9)] {
                let (mut client, _) = listener.accept().unwrap();
                assert_eq!(recv(&mut client).unwrap()["request"], "info");
                send(
                    &mut client,
                    &json!({"owner":"cx","target":"loop","id":name,"next":8}),
                )
                .unwrap();
                if name == id {
                    assert_eq!(recv(&mut client).unwrap()["request"]["offset"], 2);
                    send(&mut client, &json!({"next":end,"lost":3,"base64":"AP+A"})).unwrap();
                }
            }
        });
        assert!(read_background(root.path(), "../fake", 0).is_err());
        assert!(read_background(root.path(), id, 2).is_err());
        let row = read_background(root.path(), id, 2).unwrap();
        assert_eq!(row, json!({"next":8,"lost":3,"base64":"AP+A"}));
        assert!(read_background(root.path(), id, 2).is_err());
        worker.join().unwrap();
    }
}
