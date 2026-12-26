//! 将现有桌面会话临时借给共享 Rust 仪器。只订阅 RX，沿用原写队列和驱动回执。
use super::{
    commands::enqueue,
    state::{current, Sessions},
    Result,
};
use crate::err;
use scx_core::{
    automation::{self, Responder, Rule, Suite},
    serial::Params,
    session::Link,
    transfer,
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    io,
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc, Arc,
    },
};
use tauri::{AppHandle, Manager};

// 窗口绑定单次会话 ID。重复打开只聚焦，重连必须由用户重新选择，绝不按名称跟随到另一台设备。
pub(crate) fn terminal_window(app: &AppHandle, id: u32, op: &str) -> Result<Value> {
    let label = format!("terminal-{id}");
    let title = format!("SuperConnectX · 终端 #{id}");
    if let Some(view) = app.get_webview_window(&label) {
        match op {
            "open" => {
                if !crate::is_smoke() {
                    view.unminimize().map_err(err)?;
                    view.show().map_err(err)?;
                    view.set_focus().map_err(err)?;
                }
            }
            "ready" => view.set_title(&title).map_err(err)?,
            "status" if crate::is_smoke() => return Ok(json!(view.title().map_err(err)? == title)),
            "close" if crate::is_smoke() => view.destroy().map_err(err)?,
            _ => return Err("独立窗口操作无效".into()),
        }
        return Ok(Value::Null);
    }
    if op != "open" {
        return Err("独立窗口已关闭".into());
    }
    current(&app.state::<Sessions>(), id, |c| {
        let s = c.screen.state.lock().map_err(err)?;
        if !s.capture_allowed || s.error.is_some() {
            return Err("请选择在线的串口、TCP 或 UDP 会话".into());
        }
        Ok(())
    })?;
    tauri::WebviewWindowBuilder::new(app, label, tauri::WebviewUrl::App("index.html".into()))
        .title("SuperConnectX · 正在读取终端")
        .inner_size(760., 480.)
        .min_inner_size(380., 250.)
        .visible(!crate::is_smoke())
        .focused(!crate::is_smoke())
        .disable_drag_drop_handler()
        .build()
        .map_err(err)?;
    Ok(Value::Null)
}

pub(super) struct Subscription {
    token: String,
    stop: Arc<AtomicBool>,
    tx: Option<mpsc::SyncSender<Vec<u8>>>,
}
impl Subscription {
    pub(super) fn receive(&mut self, bytes: &[u8]) {
        // 不能阻塞终端工作线程。溢出断开通道，未确认的后续数据不可继续参与判定。
        if self
            .tx
            .as_ref()
            .is_some_and(|s| s.try_send(bytes.to_vec()).is_err())
        {
            self.tx = None
        }
    }
}
pub(super) fn authorize(task: Option<&Subscription>, token: Option<&str>) -> Result<()> {
    match (task, token) {
        (None, None) => Ok(()),
        (Some(t), Some(k)) if t.token == k && t.tx.is_some() && !t.stop.load(Ordering::Relaxed) => {
            Ok(())
        }
        _ => Err("会话被仪器占用、已停止或接收溢出".into()),
    }
}
pub(crate) fn cancel(app: &AppHandle, id: u32, token: &str) -> Result<Value> {
    current(&app.state::<Sessions>(), id, |c| {
        let mut s = c.screen.state.lock().map_err(err)?;
        if let Some(t) = s.task.as_ref().filter(|t| t.token == token) {
            t.stop.store(true, Ordering::Relaxed);
            return Ok(json!(true));
        }
        // 启动与停止分别在阻塞线程池调度。停止先到时记下令牌，避免稍后才启动的任务继续发包。
        if s.task.is_none() {
            s.cancelled_task = Some(token.into())
        }
        Ok(json!(false))
    })
}
struct Port<'a> {
    app: &'a AppHandle,
    id: u32,
    token: &'a str,
    rx: mpsc::Receiver<Vec<u8>>,
    pending: std::collections::VecDeque<u8>,
    udp: bool,
}
impl<'a> Port<'a> {
    fn attach(app: &'a AppHandle, id: u32, token: &'a str, stop: &Arc<AtomicBool>) -> Result<Self> {
        let state = app.state::<Sessions>();
        let order = current(&state, id, |c| Ok(c.order.clone()))?;
        let _guard = order.blocking_lock();
        let (tx, rx) = mpsc::sync_channel(64);
        let udp = current(&state, id, |c| {
            let mut s = c.screen.state.lock().map_err(err)?;
            super::sharing::idle(&s)?;
            if s.cancelled_task.as_deref() == Some(token) {
                return Err("任务已取消".into());
            }
            if !s.capture_allowed || s.lab_waiting || s.task.is_some() || token.is_empty() {
                return Err("仅支持空闲的串口、TCP 或 UDP 会话".into());
            }
            s.task = Some(Subscription {
                token: token.to_owned(),
                tx: Some(tx),
                stop: stop.clone(),
            });
            Ok(s.datagram)
        })?;
        Ok(Self {
            app,
            id,
            token,
            rx,
            pending: Default::default(),
            udp,
        })
    }
}
impl Drop for Port<'_> {
    fn drop(&mut self) {
        // 停止、断线、第二路接管失败均走同一出口。旧任务析构不能撤销新任务。
        let _ = current(&self.app.state::<Sessions>(), self.id, |c| {
            let mut screen = c.screen.state.lock().map_err(err)?;
            if screen.task.as_ref().is_some_and(|t| t.token == self.token) {
                screen.task = None
            }
            Ok(())
        });
    }
}
fn read_task(
    rx: &mpsc::Receiver<Vec<u8>>,
    pending: &mut std::collections::VecDeque<u8>,
    buf: &mut [u8],
    check: impl FnOnce() -> Result<()>,
) -> io::Result<usize> {
    use std::io::Read;
    if buf.is_empty() {
        return Ok(0);
    }
    if pending.is_empty() {
        match rx.recv_timeout(scx_core::WAIT) {
            Ok(bytes) => pending.extend(bytes),
            Err(mpsc::RecvTimeoutError::Disconnected) => {
                return Err(io::Error::other("接收溢出或会话已结束"))
            }
            Err(mpsc::RecvTimeoutError::Timeout) => {}
        }
    }
    // 等待新数据（锁外）→ 核对会话及订阅 → 交付字节。发送端关闭后队列仍可读，
    // 溢出、停止或掉线时必须拒绝已排队的应答，包括上一次只读了部分的块。
    check().map_err(io::Error::other)?;
    if pending.is_empty() {
        return Err(io::ErrorKind::TimedOut.into());
    }
    pending.read(buf)
}
impl io::Read for Port<'_> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        read_task(&self.rx, &mut self.pending, buf, || {
            current(&self.app.state::<Sessions>(), self.id, |c| {
                let s = c.screen.state.lock().map_err(err)?;
                if let Some(e) = &s.error {
                    return Err(e.clone());
                }
                authorize(s.task.as_ref(), Some(self.token))
            })
        })
    }
}
impl Link for Port<'_> {
    fn begin_request(&mut self) -> io::Result<u32> {
        // 旧步骤完成后可能还有整块应答排队。持有 Screen 锁时换通道，写入前后都不读取旧队列。
        let (tx, rx) = mpsc::sync_channel(64);
        current(&self.app.state::<Sessions>(), self.id, |c| {
            let mut s = c.screen.state.lock().map_err(err)?;
            authorize(s.task.as_ref(), Some(self.token))?;
            s.task.as_mut().ok_or("任务已结束")?.tx = Some(tx);
            Ok(())
        })
        .map_err(io::Error::other)?;
        self.pending.clear();
        self.rx = rx;
        Ok(0)
    }
    fn pending(&self) -> io::Result<u32> {
        Ok(self.pending.len() as u32)
    }
    fn send_part(&mut self, bytes: &[u8]) -> io::Result<usize> {
        if self.udp && bytes.len() > 16384 {
            return Err(io::Error::other("UDP 数据报超过桌面发送上限 16 KiB"));
        }
        let n = bytes.len().min(16384);
        tauri::async_runtime::block_on(enqueue(
            self.app.state(),
            self.id,
            Some(bytes[..n].to_vec()),
            None,
            Some(true),
            Some(self.token),
        ))
        .map_err(io::Error::other)?;
        Ok(n)
    }
}
#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum Job {
    Registers {
        request: scx_core::instrument::Registers,
    },
    Bridge {
        peer: u32,
    },
    Respond {
        rules: Vec<Rule>,
    },
    Suite {
        suite: Suite,
        sn: String,
        firmware: String,
    },
    Modem {
        name: String,
        base64: String,
        y: bool,
    },
}
pub fn run(app: &AppHandle, id: u32, token: String, encoding: String, job: Job) -> Result<Value> {
    use base64::{engine::general_purpose::STANDARD, Engine};
    let params = Params {
        encoding,
        ..Default::default()
    };
    let stop = Arc::new(AtomicBool::new(false));
    let mut a = Port::attach(app, id, &token, &stop)?;
    let result = match job {
        Job::Bridge { peer } => {
            let mut b = Port::attach(app, peer, &token, &stop)?;
            transfer::bridge(&mut a, &mut b, &stop, None)
        }
        Job::Registers { request } => {
            a.begin_request().map_err(err)?;
            request.execute(&mut a, &stop)
        }
        Job::Respond { rules } => Responder::new(rules, &params)?.run(&mut a, &stop, None),
        Job::Suite {
            suite,
            sn,
            firmware,
        } => {
            let dir = crate::profiles::directory(app)?;
            let report = suite.run(&mut a, &params, &sn, &firmware, &stop)?;
            automation::save_report(&dir, &report)?;
            return Ok(report);
        }
        Job::Modem { name, base64, y } => {
            if a.udp || base64.len() > 23 * 1024 * 1024 {
                return Err("请选择串口或 TCP，文件最大 16 MiB".into());
            }
            transfer::modem(
                &mut a,
                &name,
                &STANDARD.decode(base64).map_err(err)?,
                y,
                &stop,
            )
        }
    };
    if stop.load(Ordering::Relaxed) {
        Ok(json!({"status":"STOP"}))
    } else {
        result
    }
}

use scx_core::{
    instrument::{Input, Wave},
    scope::Traffic,
};
use std::{sync::Mutex, time::Instant};
pub(super) struct Tap {
    token: String,
    start: Instant,
    traffic: Traffic,
    wave: Option<Arc<Mutex<Wave>>>,
    data: Vec<u8>,
    overflow: bool,
}
impl Tap {
    fn us(&self) -> u64 {
        self.start.elapsed().as_micros() as u64
    }
    pub(super) fn input(&mut self, data: &[u8]) {
        self.traffic.input(self.us(), data);
        if self.wave.is_some() && !self.overflow {
            // 发生缺口后无法判断无帧头采样的字节对齐位置，停止解析，要求重新同步。
            if self.data.len() + data.len() > 256 * 1024 {
                self.overflow = true
            } else {
                self.data.extend_from_slice(data)
            }
        }
    }
    pub(super) fn sent(&mut self, bytes: usize) {
        self.traffic.sent(self.us(), bytes)
    }
}
pub fn scope(
    app: &AppHandle,
    id: u32,
    token: String,
    op: String,
    input: Option<Input>,
    encoding: String,
) -> Result<Value> {
    let display = current(&app.state::<Sessions>(), id, |c| Ok(c.screen.clone()))?;
    let wave = input
        .map(|cfg| Wave::new(cfg, &encoding))
        .transpose()?
        .map(|w| Arc::new(Mutex::new(w)));
    let mut s = display.state.lock().map_err(err)?;
    if !s.capture_allowed {
        return Err("示波仅支持串口、TCP、UDP".into());
    }
    if op == "start" {
        if s.scope.is_some() {
            return Err("请先停止正在运行的示波器".into());
        }
        s.scope = Some(Box::new(Tap {
            token,
            start: Instant::now(),
            traffic: Traffic::default(),
            wave,
            data: vec![],
            overflow: false,
        }));
        return Ok(Value::Null);
    }
    if !s.scope.as_ref().is_some_and(|t| t.token == token) {
        return Err("示波订阅已失效".into());
    }
    if op == "stop" {
        s.scope = None;
        return Ok(Value::Null);
    }
    if op != "poll" {
        return Err("无效示波操作".into());
    }
    if let Some(e) = &s.error {
        return Err(e.clone());
    }
    let t = s.scope.as_mut().unwrap();
    if t.overflow {
        return Err("示波队列超过 256 KiB，请降低采样率后重新开始".into());
    }
    let mut stats = t.traffic.drain(t.us());
    let data = std::mem::take(&mut t.data);
    let wave = t.wave.clone();
    drop(s);
    // 只在锁内交接原始字节。正则、拆帧和频谱计算一律不持有终端锁。
    if let Some(w) = wave {
        stats["decoded"] = w.lock().map_err(err)?.push(&data)?
    }
    Ok(stats)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn overflow_revokes_queued_and_partially_read_replies() {
        for consume_first in [false, true] {
            let (tx, rx) = mpsc::sync_channel(1);
            let mut task = Subscription {
                token: "suite".into(),
                tx: Some(tx),
                stop: Default::default(),
            };
            let mut pending = Default::default();
            let mut output = [0; 3];
            task.receive(b"OK\n");
            if consume_first {
                let n = read_task(&rx, &mut pending, &mut output[..1], || {
                    authorize(Some(&task), Some("suite"))
                })
                .unwrap();
                assert_eq!(n, 1);
                assert_eq!(output[0], b'O');
                task.receive(b"another frame");
            }
            task.receive(b"overflow");
            let before = output;
            assert!(read_task(&rx, &mut pending, &mut output, || authorize(
                Some(&task),
                Some("suite")
            ))
            .is_err());
            assert_eq!(output, before);
        }
    }
    #[test]
    fn instrument_is_exclusive_and_overflow_revokes_writes() {
        let (tx, _rx) = mpsc::sync_channel(1);
        let mut task = Subscription {
            token: "new".into(),
            tx: Some(tx),
            stop: Default::default(),
        };
        assert!(authorize(None, None).is_ok());
        assert!(authorize(Some(&task), None).is_err());
        assert!(authorize(Some(&task), Some("old")).is_err());
        assert!(authorize(Some(&task), Some("new")).is_ok());
        task.receive(&[1]);
        task.receive(&[2]);
        assert!(authorize(Some(&task), Some("new")).is_err());
    }
}
