//! 桌面串口发布为本机会话。驱动只在桌面进程中，客户端只传入要写的字节。
use super::{recv, send, RxWindow, UnixListener, UnixStream, TTL};
use crate::{
    preferences::SerialPreferences,
    serial::Update,
    wire::{MAX_PACKET, MAX_REPLY},
};
use anyhow::{ensure, Result};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};
use std::{
    io,
    path::Path,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    thread,
    time::Duration,
};

// 每个套接字单独持有写租约。退出或超时会丢弃 writer，桌面通过弱引用判断占用状态。
pub type Writer = Box<dyn Fn(Vec<u8>) -> std::result::Result<u64, String> + Send>;
type Reserve = dyn Fn(&str) -> std::result::Result<Writer, String> + Send + Sync;
struct Owner {
    id: String,
    target: String,
    active: AtomicBool,
    settings: Mutex<SerialPreferences>,
    window: Mutex<RxWindow>,
    reserve: Box<Reserve>,
}

pub struct Share(Arc<Owner>);

impl Drop for Share {
    fn drop(&mut self) {
        // 并发读者仍可能在套接字上等待，终止发布必须独立于读者的生命周期。
        self.0.active.store(false, Ordering::Release);
    }
}

impl Share {
    pub fn start(
        dir: &Path,
        target: &str,
        settings: SerialPreferences,
        reserve: impl Fn(&str) -> std::result::Result<Writer, String> + Send + Sync + 'static,
    ) -> Result<Self> {
        let temp = tempfile::Builder::new()
            .prefix("S")
            .rand_bytes(20)
            .tempdir_in(dir)?;
        let id = temp
            .path()
            .file_name()
            .unwrap()
            .to_string_lossy()
            .into_owned();
        let listener = UnixListener::bind(temp.path().join("owner"))?;
        listener.set_nonblocking(true)?;
        let owner = Arc::new(Owner {
            id,
            target: target.into(),
            active: AtomicBool::new(true),
            settings: Mutex::new(settings),
            window: Mutex::new(RxWindow::default()),
            reserve: Box::new(reserve),
        });
        let service = owner.clone();
        thread::Builder::new()
            .name("cx-sessions".into())
            .spawn(move || {
                let slots = Arc::new(());
                while service.active.load(Ordering::Acquire) {
                    match listener.accept() {
                        Ok((socket, _)) => {
                            if Arc::strong_count(&slots) > 16 {
                                continue;
                            }
                            let guard = slots.clone();
                            let state = service.clone();
                            let _ =
                                thread::Builder::new()
                                    .name("cx-client".into())
                                    .spawn(move || {
                                        let _guard = guard;
                                        let _ = state.serve(socket);
                                    });
                        }
                        Err(e) if e.kind() == io::ErrorKind::WouldBlock => {
                            thread::sleep(Duration::from_millis(20))
                        }
                        Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
                        Err(_) => break,
                    }
                }
                service.active.store(false, Ordering::Release);
                // Windows 必须先释放监听句柄，再清理会话目录。
                drop(listener);
                drop(temp);
            })?;
        Ok(Self(owner))
    }
    pub fn id(&self) -> &str {
        &self.0.id
    }
    pub fn position(&self) -> Result<u64> {
        self.0
            .window
            .lock()
            .map(|w| w.end)
            .map_err(|_| anyhow::anyhow!("接收窗口不可用"))
    }
    pub fn receive(&self, bytes: &[u8]) {
        if let Ok(mut window) = self.0.window.lock() {
            window.append(bytes);
        }
    }

    // 与桌面清屏同步丢弃历史。保留位置，旧游标仍能看到丢失量，已开始的等待不会倒退。
    pub fn clear(&self) {
        if let Ok(mut window) = self.0.window.lock() {
            let len = window.data.len();
            window.discard(len);
        }
    }

    // 驱动确认成功后才同步参数。HEX 显示是桌面视图偏好，不能改变 CLI 的原始回复。
    pub fn configured(&self, change: Update) {
        let Ok(mut prefs) = self.0.settings.lock() else {
            return;
        };
        match change {
            Update::Baud(v) => prefs.baud = v,
            Update::DataBits(v) => prefs.params.data_bits = v,
            Update::StopBits(v) => prefs.params.stop_bits = v,
            Update::Dtr(v) => prefs.params.dtr = Some(v),
            Update::Rts(v) => prefs.params.rts = Some(v),
            Update::WriteTimeout(v) => prefs.params.write_timeout = v,
            Update::Parity(v) => prefs.params.parity = v,
            Update::FlowControl(v) => prefs.params.flow_control = v,
            Update::Encoding(v) => prefs.params.encoding = v,
            Update::PacketTimeout(v) => prefs.params.packet_timeout = v,
            Update::HexDisplayMode(_) => {}
        }
    }
}

impl Owner {
    fn serve(&self, mut socket: UnixStream) -> Result<()> {
        socket.set_nonblocking(false)?;
        socket.set_read_timeout(Some(TTL))?;
        socket.set_write_timeout(Some(TTL))?;
        let mut writer = None;
        let mut observed = None;
        loop {
            let request = recv(&mut socket)?;
            ensure!(request["version"] == 1, "会话协议版本不符");
            ensure!(self.active.load(Ordering::Acquire), "桌面会话已结束");
            let op = &request["request"];
            // 锁只覆盖快照，绝不能带锁等待外部套接字或串口驱动。
            let reply = if op == "info" {
                let settings = self
                    .settings
                    .lock()
                    .map_err(crate::err)
                    .map_err(anyhow::Error::msg)?
                    .clone();
                let end = self
                    .window
                    .lock()
                    .map_err(crate::err)
                    .map_err(anyhow::Error::msg)?
                    .end;
                observed = Some(settings.clone());
                json!({"id":self.id,"owner":"desktop","settings":settings,"target":self.target,
                    "pid":std::process::id(),"recording":false,"next":end})
            } else if let Some(pos) = op["offset"].as_u64() {
                let max = op["limit"]
                    .as_u64()
                    .unwrap_or(MAX_REPLY as u64)
                    .min(MAX_REPLY as u64);
                self.window
                    .lock()
                    .map_err(crate::err)
                    .map_err(anyhow::Error::msg)?
                    .snapshot(pos, max as usize, op["lineEncoding"].as_str())
            } else {
                match self.control(op, &mut writer, observed.as_ref()) {
                    Ok(v) => v,
                    Err(e) => json!({"status":4,"error":e}),
                }
            };
            ensure!(self.active.load(Ordering::Acquire), "桌面会话已结束");
            send(&mut socket, &reply)?;
        }
    }
    fn control(
        &self,
        op: &Value,
        writer: &mut Option<Writer>,
        observed: Option<&SerialPreferences>,
    ) -> std::result::Result<Value, String> {
        if op == "lease" {
            if writer.is_none() {
                let tx = (self.reserve)(&self.id)?;
                // 命令编码到占用会话之间可能发生参数切换，拒绝旧封包而非重新编码再发送。
                if observed != Some(&*self.settings.lock().map_err(crate::err)?) {
                    return Err("串口参数已更新，请重新核对命令".into());
                }
                *writer = Some(tx);
            }
            return Ok(json!({"leased":true}));
        }
        let payload = op["send"]
            .as_str()
            .ok_or("关闭和录制桌面会话请使用桌面端")?;
        let transmit = writer.as_ref().ok_or("写入需要先占用本次连接")?;
        let bytes = STANDARD.decode(payload).map_err(|_| "无效的发送内容")?;
        let len = bytes.len();
        if !(1..=MAX_PACKET).contains(&len) {
            return Err("发送长度无效".into());
        }
        let next = transmit(bytes)?;
        Ok(json!({"sent":len,"next":next}))
    }
}

#[test]
#[cfg(feature = "instruments")]
fn dashboard_keeps_whole_lines_after_clear_or_rollover() {
    use super::dashboard;
    use crate::log_template::{Template, EXAMPLE};
    let dir = tempfile::tempdir().unwrap();
    let share = Share::start(dir.path(), "loop", Default::default(), |_| {
        panic!("仪表盘不应申请写入")
    })
    .unwrap();
    let template = Template::parse(EXAMPLE).unwrap();
    let read = || dashboard(dir.path(), share.id(), &template).unwrap();
    share.receive(b"10 INFO [pump] temp=91\r\n");
    let before = share.position().unwrap();
    share.clear();
    share.clear();
    share.receive(b"11 INFO [pump] temp=30\r\n");
    let result = read();
    assert_eq!(result["window"]["lost"], before);
    assert_eq!(
        result["dashboard"][0]["metrics"][0]["series"],
        json!([30.0])
    );
    share.receive(b"partial");
    share.clear();
    share.receive(b"12 INFO [pump] temp=92\r");
    assert_eq!(read()["lines"], 0);
    // 清屏恰好分开 CRLF 时，单独的 LF 不能记作新行。
    share.clear();
    share.receive(b"\n13 INFO [pump] temp=40\n");
    assert_eq!(read()["lines"], 1);
    let mut data = b"14 INFO [pump] temp=83\n".to_vec();
    data.resize(MAX_REPLY, b'x');
    share.receive(&data);
    let result = read();
    assert_eq!(result["lines"], 1);
    assert_eq!(
        result["dashboard"][0]["metrics"][0]["series"],
        json!([83.0])
    );
}

#[test]
fn desktop_window_keeps_readers_independent_and_expires_with_owner() {
    use super::{channel, list, read_background, request};
    let dir = tempfile::tempdir().unwrap();
    let share = Share::start(dir.path(), "loop", Default::default(), |_| {
        Ok(Box::new(|_| panic!("未经确认的发送")))
    })
    .unwrap();
    let id = share.id().to_string();
    assert_eq!(list(dir.path()).unwrap()[0]["owner"], "desktop");
    assert!(read_background(dir.path(), &id, 0).is_err());
    let mut a = channel(dir.path(), &id).unwrap();
    let mut b = channel(dir.path(), &id).unwrap();
    share.receive(&[0, 255, 128]);
    for socket in [&mut a, &mut b] {
        let row = request(socket, json!({"offset":0})).unwrap();
        assert_eq!(row["base64"], "AP+A");
        assert_eq!(row["next"], 3);
    }
    for op in [
        json!("close"),
        json!("lease"),
        json!("stop"),
        json!({"send":"QQ=="}),
        json!({"record":"x"}),
    ] {
        assert_eq!(request(&mut a, op).unwrap()["status"], 4);
    }
    request(&mut b, json!("info")).unwrap();
    share.configured(Update::Baud(230400));
    assert_eq!(request(&mut b, json!("lease")).unwrap()["status"], 4);
    assert_eq!(
        request(&mut b, json!("info")).unwrap()["settings"]["baud"],
        230400
    );
    share.receive(&vec![1; MAX_REPLY]);
    let row = request(&mut b, json!({"offset":0,"limit":1})).unwrap();
    assert_eq!(row["lost"], 3);
    assert_eq!(row["next"], 4);
    let before_clear = share.position().unwrap();
    share.clear();
    assert_eq!(share.position().unwrap(), before_clear);
    share.receive(b"OK");
    let row = request(&mut b, json!({"offset":0})).unwrap();
    assert_eq!(row["lost"], before_clear);
    assert_eq!(row["base64"], "T0s=");
    assert_eq!(row["next"], before_clear + 2);
    drop(share);
    assert!(request(&mut a, json!({"offset":3})).is_err());
    assert!(list(dir.path()).unwrap().is_empty());
}
