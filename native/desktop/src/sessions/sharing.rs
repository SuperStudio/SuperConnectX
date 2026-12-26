//! 串口仍由桌面 worker 独占。cx 通过同一写队列借用连接，关闭 CLI 只释放本次占用。
use super::{
    screen::Screen,
    state::{current, Registry, Sessions},
    transport::{Ack, Packet, Work},
    Result,
};
use crate::err;
use scx_core::{
    local::{runtime, Share, Writer},
    preferences::SerialPreferences,
};
use serde_json::{json, Value};
use std::{
    path::Path,
    sync::{Arc, Mutex, Weak},
    time::{Duration, Instant},
};

pub fn list(state: &Sessions) -> Result<Vec<Value>> {
    let slot = state.lock().map_err(err)?;
    let mut serials = Vec::new();
    for (id, c) in &slot.active {
        let screen = c.screen.state.lock().map_err(err)?;
        if let Some(name) = &screen.serial_name {
            serials.push(json!({"id":id,"target":name,"shared":screen.cli_share.as_ref().map(Share::id),"error":screen.cli_error}));
        }
    }
    serials.sort_by_key(|item| item["id"].as_u64());
    Ok(serials)
}

pub(super) fn publish(
    state: &Sessions,
    id: u32,
    root: &Path,
    name: &str,
    prefs: SerialPreferences,
) -> Result<Share> {
    let dir = runtime(root, true).map_err(err)?;
    // 不在监听器中持有 AppHandle 或串口发送端，否则关闭窗口时会等到最后一个读者退出。
    let registry = Arc::downgrade(state);
    Share::start(&dir, name, prefs, move |token| {
        reserve(&registry, id, token)
    })
    .map_err(err)
}

pub(super) fn idle(screen: &Screen) -> Result<()> {
    if screen.cli_writer.strong_count() != 0 {
        return Err("CLI 正在发送或等待应答，请稍后再试".into());
    }
    Ok(())
}

fn matches(screen: &Screen, token: &str) -> Result<()> {
    if screen.error.is_some() || screen.cli_share.as_ref().map(Share::id) != Some(token) {
        return Err("原串口已断开，请重新查询会话".into());
    }
    Ok(())
}

fn reserve(registry: &Weak<Mutex<Registry>>, id: u32, token: &str) -> Result<Writer> {
    let state = registry.upgrade().ok_or("桌面已关闭")?;
    let lease = Arc::new(());
    current(&state, id, |c| {
        // 只尝试立即取得入队锁，避免持有连接表时等待其他发送者或串口配置回执。
        let _order = c.order.try_lock().map_err(|_| "串口忙，请稍后再试")?;
        let mut s = c.screen.state.lock().map_err(err)?;
        matches(&s, token)?;
        idle(&s)?;
        if s.task.is_some() || s.lab_waiting {
            return Err("当前连接正在执行其他任务".into());
        }
        s.cli_writer = Arc::downgrade(&lease);
        Ok(())
    })?;
    let weak = registry.clone();
    let token = token.to_string();
    Ok(Box::new(move |data| {
        let state = weak.upgrade().ok_or("桌面已关闭")?;
        let (done, ack) = tokio::sync::oneshot::channel();
        let ticket = Ticket {
            owner: Arc::downgrade(&lease),
            deadline: Instant::now() + Duration::from_secs(4),
            boundary: None,
            done,
        };
        current(&state, id, |c| {
            let screen = c.screen.state.lock().map_err(err)?;
            matches(&screen, &token)?;
            if !screen.cli_writer.ptr_eq(&ticket.owner) {
                return Err("写入占用已失效".into());
            }
            // 外部发送按原始字节入队。direct 避免将可能敏感的命令原文写进显示日志。
            c.sender
                .try_send(Work::Send(Packet {
                    data,
                    text: None,
                    direct: true,
                    done: Ack::Cli(ticket),
                }))
                .map_err(err)
        })?;
        // 只有整帧写完才算成功。锁外等待，串口可同时接收快速应答。
        ack.blocking_recv()
            .map_err(|_| "连接已关闭，发送结果未知")?
    }))
}

pub(super) struct Ticket {
    owner: Weak<()>,
    deadline: Instant,
    boundary: Option<u64>,
    done: tokio::sync::oneshot::Sender<Result<u64>>,
}

impl Ticket {
    // 出队 → 复核连接与写入者 → 跳过驱动里尚未读取的旧字节 → 发出第一段。
    // 已经开始的帧由同一 worker 写完，不能在半包中插入其他命令。
    pub(super) fn begin(&mut self, screen: &Screen, queued: u32) -> bool {
        if Instant::now() >= self.deadline
            || self.owner.strong_count() == 0
            || !screen.cli_writer.ptr_eq(&self.owner)
            || screen.error.is_some()
        {
            return false;
        }
        let Some(start) = screen.cli_share.as_ref().and_then(|s| s.position().ok()) else {
            return false;
        };
        self.boundary = start.checked_add(u64::from(queued));
        self.boundary.is_some()
    }

    pub(super) fn reject(self) {
        let _ = self.done.send(Err("会话已断开或写入排队超时".into()));
    }

    pub(super) fn confirm(self) {
        let _ = self
            .done
            .send(self.boundary.ok_or_else(|| "缺少写入回执".into()));
    }
}

#[cfg(test)]
mod tests {
    use super::super::{
        screen::Display,
        shutdown,
        transport::{spawn_worker, Connection},
    };
    use super::*;

    #[test]
    fn cli_writer_reports_rx_boundary_and_expires_with_desktop() {
        let root = tempfile::tempdir().unwrap();
        let state: Sessions = Default::default();
        let weak = Arc::downgrade(&state);
        let share = publish(&state, 7, root.path(), "sim", Default::default()).unwrap();
        let token = share.id().to_string();
        let mut screen = Screen::default();
        screen.recent = Some(Default::default());
        screen.serial_name = Some("sim".into());
        screen.cli_share = Some(share);
        screen.receive(b"old\n").unwrap();
        let screen = Arc::new(Display::new(screen));
        let (sender, worker) =
            spawn_worker(None, screen.clone(), Box::new(std::io::sink())).unwrap();
        state.lock().unwrap().active.insert(
            7,
            Connection {
                screen: screen.clone(),
                sender,
                worker,
                order: Default::default(),
                sample: None,
            },
        );
        assert!(reserve(&weak, 7, "expired").is_err());
        let writer = reserve(&weak, 7, &token).unwrap();
        assert!(reserve(&weak, 7, &token).is_err());
        assert!(idle(&screen.state.lock().unwrap()).is_err());
        // 普通二进制包无需脱敏，整包写成功要返回旧数据之后的 RX 游标。
        assert_eq!(writer(vec![0, 255, 128]).unwrap(), 4);
        assert_eq!(screen.state.lock().unwrap().tx, 3);
        drop(writer);
        screen.state.lock().unwrap().lab_waiting = true;
        assert!(reserve(&weak, 7, &token).is_err());
        screen.state.lock().unwrap().lab_waiting = false;
        let stale = reserve(&weak, 7, &token).unwrap();
        shutdown(&state, Some(7)).unwrap();
        assert!(stale(vec![42]).is_err());
        assert_eq!(screen.state.lock().unwrap().tx, 3);
        assert!(list(&state).unwrap().is_empty());
    }
}
