//! 后台所有者循环：独占串口、串行处理请求，并在关闭时先释放设备再确认。
use super::{
    buffer::Buffer,
    ipc::{recv, send, TTL},
    runtime::runtime,
};
use crate::{args::PortArgs, device::Target, invalid, problem, signals, stopped};
use anyhow::{ensure, Result};
use base64::{engine::general_purpose::STANDARD, Engine};
use scx_core::{
    serial::driver::Device,
    wire::{MAX_PACKET, MAX_REPLY},
};
use serde_json::{json, Value};
#[cfg(unix)]
use std::os::unix::{
    fs::OpenOptionsExt,
    net::{UnixListener, UnixStream},
};
use std::{
    fs::File,
    io::{self, Write},
    path::{Path, PathBuf},
    sync::{mpsc, Arc, Weak},
    thread,
    time::Instant,
};
#[cfg(windows)]
use uds_windows::{UnixListener, UnixStream};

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
    // 每个连接持有独立写租约令牌；连接断开后 Weak 失效，所有者无需额外通知即可回收写权限。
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
            row["next"] = json!(b.rx.end);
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
            return Ok(b.snapshot(pos, max as usize, req["lineEncoding"].as_str()));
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
            let boundary = b.rx.end + pending;
            while b.rx.end < boundary {
                ensure!(Instant::now() < job.deadline, "接收队列未就绪");
                b.receive(&mut self.port, (boundary - b.rx.end) as usize)?;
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
pub(super) fn serve(root: Option<PathBuf>, args: PortArgs) -> Result<()> {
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
            // 超过 16 个活动连接时直接丢弃新连接，防止连接耗尽线程或拖慢串口主循环。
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
            // 客户端已断开或请求超时则跳过，避免过期写入占用串口或延迟后续任务。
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
