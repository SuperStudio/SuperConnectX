//! 单连接的传输 worker 与写队列。
//!
//! 参数切换（Configure）和发送（Send）在 Connection::order 下串行进入同一有界队列，
//! 由唯一 worker 串行处理：写入成功后才推进 TX 计数，整包写完后 confirm 才记录输入
//! 日志并回执；写入失败时关闭通道唤醒等待者，半包期间不会切换到下一个请求。worker
//! 退出时统一清理 调试台应答订阅、刷盘输出并 finish Journal；失败信息写回 Screen.error
//! 并递增 revision 唤醒拉帧端。
use super::screen::Display;
use super::Result;
use crate::err;
use crate::is_smoke;
use crate::journal::Journal;
use crate::serial::Update;
use crate::transport::{Transport, WAIT};
use std::{
    io::{self, Write},
    sync::{
        mpsc::{self, Receiver, SyncSender, TryRecvError},
        Arc,
    },
    thread::{self, JoinHandle},
    time::{Duration, Instant},
};

// 收到驱动写入成功的回执后再更新“已发送”，写入失败时通道关闭唤醒等待者。
// 桌面需要知道输入是否被脱敏，CLI 需要开始写入时的 RX 位置。不能把脱敏标记当成写入结果。
pub(super) enum Ack {
    Desktop(tokio::sync::oneshot::Sender<bool>),
    Cli(super::sharing::Ticket),
}

pub(super) struct Packet {
    pub(super) direct: bool,
    pub(super) data: Vec<u8>,
    pub(super) text: Option<String>,
    pub(super) done: Ack,
}

impl Packet {
    // 延迟查询驱动，桌面正常输入不增加一次系统调用。失效的请求直接回执，绝不进入写入分支。
    fn prepare(mut self, screen: &Display, queued: impl FnOnce() -> Option<u32>) -> Option<Self> {
        if let Ack::Cli(mut ticket) = self.done {
            if !queued().is_some_and(|n| ticket.begin(&screen.state.lock().unwrap(), n)) {
                ticket.reject();
                return None;
            }
            self.done = Ack::Cli(ticket);
        }
        Some(self)
    }
}

// 记录失败与设备 I/O 失败都可能终止 worker。保留错误来源，前后台按同一事件开关提醒。
#[derive(Debug)]
struct LogFailure(io::Error);
impl std::fmt::Display for LogFailure {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "日志写入失败：{}", self.0)
    }
}
impl std::error::Error for LogFailure {}

fn log_failure(error: io::Error) -> io::Error {
    io::Error::new(error.kind(), LogFailure(error))
}

fn is_log_failure(error: &io::Error) -> bool {
    error
        .get_ref()
        .is_some_and(|cause| cause.is::<LogFailure>())
}

#[test]
fn distinguishes_recording_errors_from_device_errors() {
    let device = io::Error::other("disk");
    assert!(!is_log_failure(&device));
    assert!(is_log_failure(&log_failure(device)));
}

pub(super) fn confirm(packet: Packet, screen: &Display) -> io::Result<()> {
    // 只在写成功后推进输入状态。HEX 走原始字节路径，不当作逐键输入。
    let mut s = screen.state.lock().unwrap();
    if let Some(scope) = &mut s.scope {
        scope.sent(packet.data.len())
    }
    if let Some(feed) = &mut s.feed {
        feed.sent(packet.data.len());
    }
    let masked = packet
        .text
        .as_deref()
        .is_some_and(|text| s.redaction.mask(text));
    // 只记录确认成功的整包。逐键输入和已识别的凭据只保存占位，禁止从不完整的序列生成脚本。
    if let Some(recorder) = &mut s.capture {
        recorder.push(true, &packet.data, masked || packet.direct);
    }
    if let Some(j) = s.journal.as_mut().filter(|_| !packet.direct) {
        let label = match packet.text {
            Some(_) if masked => "***".to_owned(),
            Some(text) => text.trim_end_matches(['\r', '\n']).to_owned(),
            None => packet
                .data
                .iter()
                .map(|x| format!("{x:02X}"))
                .collect::<Vec<_>>()
                .join(" "),
        };
        j.sent(label).map_err(log_failure)?;
        screen.mark_changed(&mut s);
    }
    match packet.done {
        Ack::Desktop(reply) => {
            let _ = reply.send(masked);
        }
        Ack::Cli(ticket) => ticket.confirm(),
    }
    Ok(())
}

// 参数更新和写入共用同一个端口线程。分段发送尚未结束时，不在半包中途切换速率。
pub(super) enum Work {
    Send(Packet),
    Configure(Update, tokio::sync::oneshot::Sender<Result<()>>),
}

fn configure(update: Update, port: Option<&mut Transport>, screen: &Display) -> Result<()> {
    if !matches!(port, Some(Transport::Serial(_)))
        && !(is_smoke() && port.is_none() && screen.state.lock().map_err(err)?.journal.is_some())
    {
        return Err("仅串口会话可以调整串口参数".into());
    }
    let change = update.clone();
    let result = match update {
        Update::PacketTimeout(ms) => screen
            .state
            .lock()
            .map_err(err)?
            .journal
            .as_mut()
            .ok_or("缺少串口日志")?
            .set_packet_timeout(ms),
        Update::Encoding(value) => screen.state.lock().map_err(err)?.codec.set_encoding(value),
        Update::HexDisplayMode(enabled) => {
            screen.state.lock().map_err(err)?.codec.set_hex(enabled);
            Ok(())
        }
        hardware => match port {
            Some(Transport::Serial(driver)) => driver.apply(hardware),
            _ => Err("内存回环没有硬件驱动".into()),
        },
    };
    if result.is_ok() {
        if let Some(share) = &screen.state.lock().map_err(err)?.cli_share {
            share.configured(change);
        }
    }
    result
}

pub struct Connection {
    pub(super) screen: Arc<Display>,
    pub(super) sender: SyncSender<Work>,
    // 只串行化本会话的编码和入队，其他连接以及接收线程不等待这个锁。
    pub(super) order: Arc<tokio::sync::Mutex<()>>,
    pub(super) worker: JoinHandle<io::Result<()>>,
    pub(super) sample: Option<tempfile::TempDir>,
}

// 同一线程串行处理读写，避免复制端口句柄。写队列有界，每轮最多处理一个请求。
pub(super) fn run(
    mut port: Option<Transport>,
    queue: Receiver<Work>,
    screen: &Display,
    out: &mut impl Write,
) -> io::Result<()> {
    // UDP 保留整个数据报，其他连接维持原来的接收区大小。
    let mut buffer = vec![
        0u8;
        if matches!(port, Some(Transport::Udp(_))) {
            65536
        } else {
            16384
        }
    ];
    let mut last = Instant::now();
    let mut dirty = false;
    let mut pending: Option<Packet> = None;
    let mut sent = 0;
    loop {
        let data = if let Some(p) = port.as_mut() {
            // macOS PTY 双向缓冲区都可能填满。大包一次写完再读，会与回显端互相等待。
            // 每轮只写一小段，并按实际写入量推进游标，让接收方向也能持续排空。
            if pending.is_none() {
                match queue.try_recv() {
                    Ok(Work::Configure(update, reply)) => {
                        let _ = reply.send(configure(update, Some(p), screen));
                    }
                    Ok(Work::Send(bytes)) => {
                        pending = bytes.prepare(screen, || match p {
                            Transport::Serial(dev) => dev.available().ok(),
                            _ => None,
                        });
                        sent = 0;
                    }
                    Err(TryRecvError::Disconnected) => break,
                    Err(TryRecvError::Empty) => {}
                }
            }
            if let Some(packet) = pending.as_ref() {
                let n = p.send(&packet.data[sent..])?;
                if n == 0 {
                    return Err(io::Error::new(io::ErrorKind::WriteZero, "写入中断"));
                }
                sent += n;
                let mut s = screen.state.lock().unwrap();
                s.tx += n as u64;
                screen.mark_changed(&mut s);
                drop(s);
                if sent == packet.data.len() {
                    confirm(pending.take().unwrap(), screen)?;
                }
            }
            if let Transport::Ssh(shell) = p {
                let size = screen.state.lock().unwrap().grid.size();
                shell.resize(size)?;
            }
            match p.receive(&mut buffer) {
                Ok(n) => &buffer[..n],
                Err(e)
                    if matches!(
                        e.kind(),
                        io::ErrorKind::TimedOut
                            | io::ErrorKind::Interrupted
                            | io::ErrorKind::WouldBlock
                    ) =>
                {
                    &[]
                }
                Err(e) => return Err(e),
            }
        } else {
            // 内存回环不占用硬件，空闲时阻塞等待发送或定时刷盘。
            let message = if dirty {
                queue.recv_timeout(WAIT)
            } else {
                queue
                    .recv()
                    .map_err(|_| mpsc::RecvTimeoutError::Disconnected)
            };
            match message {
                Ok(Work::Configure(update, reply)) => {
                    let _ = reply.send(configure(update, None, screen));
                    &[]
                }
                Ok(Work::Send(bytes)) => {
                    let Some(bytes) = bytes.prepare(screen, || Some(0)) else {
                        continue;
                    };
                    let len = bytes.data.len();
                    buffer[..len].copy_from_slice(&bytes.data);
                    screen.state.lock().unwrap().tx += len as u64;
                    confirm(bytes, screen)?;
                    &buffer[..len]
                }
                Err(mpsc::RecvTimeoutError::Disconnected) => break,
                Err(mpsc::RecvTimeoutError::Timeout) => &[],
            }
        };
        if !data.is_empty() {
            out.write_all(data).map_err(log_failure)?;
            dirty = true;
            screen
                .state
                .lock()
                .unwrap()
                .receive(data)
                .map_err(log_failure)?;
            screen.notify();
        }
        {
            let mut s = screen.state.lock().unwrap();
            if let Some(j) = &mut s.journal {
                if j.tick().map_err(log_failure)? {
                    screen.mark_changed(&mut s);
                }
            }
        }
        if dirty && last.elapsed() >= Duration::from_millis(250) {
            out.flush().map_err(log_failure)?;
            last = Instant::now();
            dirty = false;
        }
    }
    Ok(())
}

// worker 独占接收端与输出，session_open 只保留 sender 入队。启动失败必须让上层
// 放弃登记会话，不能在注册表里留下没有线程的 Connection。
pub(super) fn spawn_worker(
    port: Option<Transport>,
    screen: Arc<Display>,
    mut out: Box<dyn Write + Send>,
) -> Result<(SyncSender<Work>, JoinHandle<io::Result<()>>)> {
    let (sender, receiver) = mpsc::sync_channel(16);
    let view = screen;
    let worker = thread::Builder::new()
        .name("terminal-rx".into())
        .spawn(move || {
            let result = run(port, receiver, &view, &mut out);
            {
                let mut screen = view.state.lock().unwrap();
                screen.lab_reply = None;
                screen.cli_share = None;
                screen.serial_name = None;
            }
            let flushed = out.flush();
            let logged = view
                .state
                .lock()
                .unwrap()
                .journal
                .as_mut()
                .map_or(Ok(()), Journal::finish);
            let result = result.and(flushed.and(logged).map_err(log_failure));
            if let Err(e) = &result {
                let mut s = view.state.lock().unwrap();
                s.log_failed = is_log_failure(e);
                s.error = Some(e.to_string());
                view.mark_changed(&mut s);
            }
            result
        })
        .map_err(err)?;
    Ok((sender, worker))
}
