//! 本机 CLI 会话。套接字限制在当前用户私有目录，连接断开即释放写租约。
//! 只有所有者线程接触驱动。慢客户端只读取有界快照，不能阻塞串口采集。
use crate::{
    args::{PortArgs, Request},
    device::{paths, Target},
    invalid, output, problem,
    request::{Frame, Plan},
    signals, stopped,
};
use anyhow::{ensure, Result};
use base64::{engine::general_purpose::STANDARD, Engine};
use scx_core::{
    ports::Port,
    serial::driver::Device,
    session::Link,
    wire::{MAX_PACKET, MAX_REPLY},
};
use serde_json::{json, Value};
#[cfg(unix)]
use std::os::unix::{
    fs::{DirBuilderExt, MetadataExt, OpenOptionsExt},
    net::{UnixListener, UnixStream},
};
use std::{
    collections::VecDeque,
    fs::{self, File},
    hash::{DefaultHasher, Hash, Hasher},
    io::{self, BufRead, BufReader, Read, Write},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::{mpsc, Arc, Weak},
    thread,
    time::{Duration, Instant},
};
#[cfg(windows)]
use uds_windows::{UnixListener, UnixStream};

const CHILD: &str = "SCX_CX_OWNER";
const TTL: Duration = Duration::from_secs(5);

fn runtime(root: Option<PathBuf>, create: bool) -> Result<PathBuf> {
    let path = std::path::absolute(paths(root)?.0)?;
    let mut hash = DefaultHasher::new();
    path.canonicalize().unwrap_or(path).hash(&mut hash);
    runtime_dir(hash.finish(), create)
}
#[cfg(windows)]
fn runtime_dir(hash: u64, create: bool) -> Result<PathBuf> {
    // Windows 使用当前用户的 LocalAppData 权限，拒绝重解析点及公共临时目录回退。
    use std::os::windows::fs::MetadataExt;
    let dir = dirs::data_local_dir()
        .ok_or_else(|| invalid("找不到用户本地目录"))?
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
            if e.kind() != io::ErrorKind::AlreadyExists {
                return Err(e.into());
            }
        }
    }
    if let Ok(m) = dir.symlink_metadata() {
        ensure!(
            m.is_dir() && m.uid() == uid && m.mode() & 0o077 == 0,
            "会话目录权限无效"
        );
    } else if create {
        return Err(invalid("会话目录不可用"));
    }
    Ok(dir)
}
fn valid_id(id: &str) -> bool {
    id.len() == 21 && id.starts_with('S') && id.bytes().all(|b| b.is_ascii_alphanumeric())
}
fn channel(dir: &Path, id: &str) -> Result<UnixStream> {
    if !valid_id(id) {
        return Err(invalid("无效会话 ID"));
    }
    let socket = UnixStream::connect(dir.join(id).join("owner"))
        .map_err(|_| problem(3, "会话已结束或不存在"))?;
    socket.set_read_timeout(Some(TTL))?;
    socket.set_write_timeout(Some(TTL))?;
    Ok(socket)
}
// 长度前缀防止截断的请求被执行，也不允许对端指定无限分配。
fn send(socket: &mut UnixStream, value: &Value) -> io::Result<()> {
    let data = serde_json::to_vec(value)?;
    socket.write_all(&(data.len() as u32).to_be_bytes())?;
    socket.write_all(&data)
}
fn recv(socket: &mut UnixStream) -> io::Result<Value> {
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
fn call(socket: &mut UnixStream, cmd: Value) -> Result<Value> {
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
struct Job {
    request: Value,
    lease: Weak<()>,
    deadline: Instant,
    reply: mpsc::SyncSender<Value>,
    delivered: mpsc::Receiver<()>,
}
fn client(mut socket: UnixStream, tx: mpsc::SyncSender<Job>) -> Result<()> {
    socket.set_nonblocking(false)?;
    socket.set_read_timeout(Some(TTL))?;
    socket.set_write_timeout(Some(TTL))?;
    let token = Arc::new(());
    loop {
        let mut data = recv(&mut socket)?;
        ensure!(data["version"] == 1, "会话协议版本不符");
        let (reply, rx) = mpsc::sync_channel(1);
        let (done, delivered) = mpsc::sync_channel(1);
        tx.try_send(Job {
            delivered,
            request: data["request"].take(),
            lease: Arc::downgrade(&token),
            deadline: Instant::now() + TTL,
            reply,
        })
        .map_err(|_| problem(4, "所有者繁忙或已退出"))?;
        send(&mut socket, &rx.recv_timeout(TTL)?)?;
        let _ = done.send(());
    }
}
#[derive(Default)]
struct Buffer {
    data: VecDeque<u8>,
    end: u64,
    record: Option<(File, String, u64)>,
    failure: Option<String>,
}
impl Buffer {
    fn append(&mut self, bytes: &[u8]) {
        self.end += bytes.len() as u64;
        self.data.extend(bytes);
        self.data.drain(..self.data.len().saturating_sub(MAX_REPLY));
        if let Some((file, path, count)) = &mut self.record {
            if let Err(e) = file.write_all(bytes) {
                self.failure = Some(format!("{path} 已确认 {count} 字节，录制失败 {e}"));
                self.record = None;
            } else {
                *count += bytes.len() as u64;
            }
        }
    }
    fn snapshot(&self, offset: u64, max: usize) -> Value {
        let start = self.end - self.data.len() as u64;
        let pos = offset.clamp(start, self.end);
        let chunk: Vec<u8> = self
            .data
            .iter()
            .skip((pos - start) as usize)
            .take(max)
            .copied()
            .collect();
        json!({"base64":STANDARD.encode(&chunk),"next":pos+chunk.len() as u64,"lost":start.saturating_sub(offset),"recordError":self.failure})
    }
    fn receive(&mut self, port: &mut Device, limit: usize) -> Result<()> {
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
struct Owner {
    port: Device,
    buffer: Buffer,
    info: Value,
    writer: Weak<()>,
    closed: bool,
}
impl Owner {
    fn handle(&mut self, job: &Job) -> Result<Value> {
        let b = &mut self.buffer;
        let req = &job.request;
        if req == "info" {
            let mut row = self.info.clone();
            row["next"] = json!(b.end);
            row["recordError"] = json!(b.failure);
            row["recording"] = json!(b.record.is_some());
            return Ok(row);
        }
        if req == "close" {
            self.closed = true;
            return Ok(json!({"closed":true}));
        }
        if req == "stop" {
            if let Some(e) = b.failure.take() {
                anyhow::bail!("{e}");
            }
            let (file, path, count) = b
                .record
                .take()
                .ok_or_else(|| invalid("没有正在进行的录制"))?;
            file.sync_all()?;
            return Ok(json!({"path":path,"bytes":count}));
        }
        if let Some(path) = req["record"].as_str() {
            ensure!(
                Path::new(path).is_absolute() && b.record.is_none(),
                "路径无效或已经开始录制"
            );
            let mut options = File::options();
            #[cfg(unix)]
            options.mode(0o600);
            let f = options.create_new(true).write(true).open(path)?;
            b.record = Some((f, path.into(), 0));
            b.failure = None;
            return Ok(json!({"recording":true,"path":path}));
        }
        if let Some(pos) = req["offset"].as_u64() {
            let max = req["limit"]
                .as_u64()
                .unwrap_or(MAX_REPLY as u64)
                .min(MAX_REPLY as u64);
            return Ok(b.snapshot(pos, max as usize));
        }
        if req == "lease" {
            if self.writer.upgrade().is_some() && !self.writer.ptr_eq(&job.lease) {
                return Err(problem(4, "会话已有写入者"));
            }
            self.writer = job.lease.clone();
            return Ok(json!({"leased":true}));
        }
        if let Some(body) = req["send"].as_str() {
            ensure!(
                self.writer.ptr_eq(&job.lease) && self.writer.upgrade().is_some(),
                "写租约已过期"
            );
            let frame = STANDARD.decode(body)?;
            ensure!((1..=MAX_PACKET).contains(&frame.len()), "帧大小无效");
            // 已排队的输入也计入日志，但不属于随后发送的应答。
            let pending = self.port.available()? as u64;
            let boundary = b.end + pending;
            while b.end < boundary {
                ensure!(Instant::now() < job.deadline, "接收队列未就绪");
                b.receive(&mut self.port, (boundary - b.end) as usize)?;
            }
            let mut n = 0;
            while n < frame.len() {
                match self.port.send(&frame[n..]) {
                    Ok(0) | Err(_) => break,
                    Ok(size) => n += size,
                }
            }
            return Ok(json!({"sent":n,"next":boundary}));
        }
        Err(invalid("未知会话操作"))
    }
}
fn serve(root: Option<PathBuf>, args: PortArgs) -> Result<()> {
    #[cfg(unix)]
    rustix::process::setsid()?;
    signals()?;
    let target = Target::resolve(root.clone(), &args, false)?;
    let port = target.open()?;
    let dir = runtime(root, true)?;
    let tmp = tempfile::Builder::new()
        .prefix("S")
        .rand_bytes(20)
        .tempdir_in(dir)?;
    let id = tmp.path().file_name().unwrap().to_string_lossy();
    let listener = UnixListener::bind(tmp.path().join("owner"))?;
    let info = json!({"id":id,"owner":"cx","pid":std::process::id(),"target":target.port.path,"settings":target.prefs});
    let mut owner = Owner {
        port,
        info: info.clone(),
        buffer: Buffer::default(),
        writer: Weak::new(),
        closed: false,
    };
    let (tx, rx) = mpsc::sync_channel::<Job>(32);
    thread::spawn(move || {
        let active = Arc::new(());
        for socket in listener.incoming().flatten() {
            if Arc::strong_count(&active) > 16 {
                continue;
            }
            let guard = active.clone();
            let sender = tx.clone();
            thread::spawn(move || {
                let _guard = guard;
                let _ = client(socket, sender);
            });
        }
    });
    writeln!(io::stdout(), "{info}")?;
    while !stopped() && !owner.closed {
        for job in rx.try_iter().take(16) {
            if job.lease.upgrade().is_none() || Instant::now() >= job.deadline {
                continue;
            }
            let result = owner.handle(&job).unwrap_or_else(|e| {
                let status = e.downcast_ref::<crate::Code>().map_or(1, |c| c.0);
                json!({"error":e.to_string(),"status":status})
            });
            if owner.closed {
                // 先释放串口再确认关闭，避免客户端立即重开时仍然占用。
                drop(owner);
                drop(tmp);
                let _ = job.reply.send(result);
                let _ = job.delivered.recv_timeout(TTL);
                return Ok(());
            }
            let _ = job.reply.send(result);
        }
        if !owner.closed {
            owner.buffer.receive(&mut owner.port, 4096)?;
        }
    }
    Ok(())
}
pub fn launch(root: Option<PathBuf>, args: PortArgs, json: bool) -> Result<u8> {
    if std::env::var_os(CHILD).is_some() {
        if let Err(e) = serve(root, args) {
            let _ = writeln!(
                io::stdout(),
                "{}",
                json!({"error":e.to_string(),"status":e.downcast_ref::<crate::Code>().map_or(1,|c|c.0)})
            );
        }
        return Ok(0);
    }
    let mut cmd = Command::new(std::env::current_exe()?);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        // CREATE_NO_WINDOW 和 CREATE_NEW_PROCESS_GROUP，避免从启动终端继承 Ctrl+C。
        cmd.creation_flags(0x08000200);
    }
    let mut child = cmd
        .args(std::env::args_os().skip(1))
        .env(CHILD, "1")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()?;
    let mut line = String::new();
    BufReader::new(child.stdout.take().unwrap()).read_line(&mut line)?;
    let info: Value = serde_json::from_str(&line)?;
    if let Some(message) = info["error"].as_str() {
        let _ = child.wait();
        return Err(problem(info["status"].as_u64().unwrap_or(1) as u8, message));
    }
    output(json, info.clone(), info["id"].as_str().unwrap_or_default())?;
    Ok(0)
}
pub fn list(root: Option<PathBuf>, json: bool) -> Result<()> {
    let dir = runtime(root, false)?;
    let mut rows = vec![];
    if dir.try_exists()? {
        for e in fs::read_dir(&dir)? {
            let id = e?.file_name().to_string_lossy().into_owned();
            if let Ok(v) = channel(&dir, &id).and_then(|mut s| call(&mut s, json!("info"))) {
                rows.push(v);
            }
        }
    }
    output(json, json!(rows), serde_json::to_string_pretty(&rows)?)
}
pub fn control(root: Option<PathBuf>, id: &str, cmd: Value, json: bool) -> Result<()> {
    let mut stream = channel(&runtime(root, false)?, id)?;
    let value = call(&mut stream, cmd)?;
    output(json, value.clone(), value)
}
pub fn logs(root: Option<PathBuf>, id: &str, tail: usize, follow: bool, json: bool) -> Result<()> {
    let mut stream = channel(&runtime(root, false)?, id)?;
    signals()?;
    let end = call(&mut stream, json!("info"))?["next"].as_u64().unwrap();
    let mut pos = if tail == 0 { end } else { 0 };
    let mut first = true;
    loop {
        let mut value = call(&mut stream, json!({"offset":pos}))?;
        pos = value["next"].as_u64().unwrap();
        let mut bytes = STANDARD.decode(value["base64"].as_str().unwrap())?;
        if first && tail > 0 {
            let begin = bytes
                .split_inclusive(|b| *b == b'\n')
                .count()
                .saturating_sub(tail);
            let skip = bytes
                .split_inclusive(|b| *b == b'\n')
                .take(begin)
                .map(|s| s.len())
                .sum::<usize>();
            bytes.drain(..skip);
            value["base64"] = json!(STANDARD.encode(&bytes));
        }
        if !bytes.is_empty() || !follow {
            if crate::events::enabled() {
                crate::events::emit(if follow { "item" } else { "result" }, value, 0, "")?;
            } else if json {
                output(true, value, "")?;
            } else {
                if value["lost"] != 0 {
                    eprintln!("遗漏 {} 字节", value["lost"]);
                }
                io::stdout().write_all(&bytes)?;
                io::stdout().flush()?;
            }
        }
        first = false;
        if !follow || stopped() {
            break;
        }
        thread::sleep(Duration::from_millis(50));
    }
    if follow && crate::events::enabled() {
        crate::events::emit("summary", json!({"next":pos}), 0, "")?;
    }
    Ok(())
}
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

#[test]
fn slow_reader_sees_lost_bytes() {
    let mut b = Buffer::default();
    b.append(&vec![42; MAX_REPLY]);
    b.append(b"new");
    let row = b.snapshot(0, 2);
    assert_eq!(row["next"], 5);
    assert_eq!(row["lost"], 3);
    assert_eq!(b.snapshot(MAX_REPLY as u64, 3)["base64"], "bmV3");
    assert!(!valid_id("../S123"));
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
