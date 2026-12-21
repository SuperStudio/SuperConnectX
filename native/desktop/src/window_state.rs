//! 记住主窗口的位置、尺寸和最大化状态。恢复只在窗口显示前设置，避免闪烁。
//! 配置损坏、屏幕变化或窗口完全移出可视区时忽略旧值，回到默认居中窗口。
//! 拖动、缩放事件在事件循环线程上连续触发，落盘合并到后台线程并限制频率，避免阻塞界面。
use serde::{Deserialize, Serialize};
use std::{
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicU64, Ordering},
        Condvar, Mutex, OnceLock,
    },
    time::{Duration, Instant},
};
use tauri::{AppHandle, Manager};

const FILE: &str = "window-state.json";
const MIN_WIDTH: u32 = 320;
const MIN_HEIGHT: u32 = 240;
// 拖动期间最多每 400 ms 写一次；停止拖动、关闭和退出路径由 flush 保证最后状态落盘。
const SAVE_INTERVAL: Duration = Duration::from_millis(400);

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct WindowState {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    #[serde(default)]
    pub maximized: bool,
}

type Screen = (i32, i32, u32, u32);

// 窗口当前的外框。maximized 单独携带，保存时与磁盘上的普通尺寸合并。
#[derive(Debug, Clone, Copy, PartialEq)]
struct Snapshot {
    rect: WindowState,
    maximized: bool,
}

// 两个矩形的重叠宽高（逻辑像素）。至少 80×60 的抓取范围落在屏幕内才算可见。
// 用 i64 计算，避免损坏的状态文件写入超大 u32 后在 i32 加法中回绕。
fn overlap(state: &WindowState, screen: Screen) -> (i64, i64) {
    let (sx, sy, sw, sh) = (
        i64::from(screen.0),
        i64::from(screen.1),
        i64::from(screen.2),
        i64::from(screen.3),
    );
    let x = i64::from(state.x);
    let y = i64::from(state.y);
    let left = x.max(sx);
    let top = y.max(sy);
    let right = (x + i64::from(state.width)).min(sx + sw);
    let bottom = (y + i64::from(state.height)).min(sy + sh);
    ((right - left).max(0), (bottom - top).max(0))
}

// 恢复前校验并修正旧布局：
// 保存位置 → 选重叠面积最大的屏幕 → 超过屏幕的尺寸收缩到屏幕内 → 位置夹回可见范围。
// 拔掉外接屏后旧值没有 80×60 可见区域则忽略，避免窗口找不回来。
fn restore_rect(state: &WindowState, screens: &[Screen]) -> Option<WindowState> {
    if state.width < MIN_WIDTH || state.height < MIN_HEIGHT {
        return None;
    }
    let mut best: Option<(i64, Screen)> = None;
    for screen in screens.iter().copied() {
        let (sw, sh) = (screen.2, screen.3);
        if sw < MIN_WIDTH || sh < MIN_HEIGHT {
            continue;
        }
        let (width, height) = overlap(state, screen);
        if width >= 80 && height >= 60 {
            let area = width * height;
            if best.is_none_or(|(seen, _)| area > seen) {
                best = Some((area, screen));
            }
        }
    }
    let (_, (sx, sy, sw, sh)) = best?;
    // 大屏保存的窗口在小屏上收缩，再夹回屏幕范围，避免右侧或底部留在屏外。
    let width = state.width.min(sw);
    let height = state.height.min(sh);
    let max_x = sx.saturating_add(i32::try_from(sw.saturating_sub(width)).unwrap_or(i32::MAX));
    let max_y = sy.saturating_add(i32::try_from(sh.saturating_sub(height)).unwrap_or(i32::MAX));
    Some(WindowState {
        x: state.x.clamp(sx, max_x),
        y: state.y.clamp(sy, max_y),
        width,
        height,
        maximized: state.maximized,
    })
}

// 合并当前外框与磁盘中的旧状态。最大化期间系统给的是全屏尺寸，保留上一次普通尺寸；
// 从未保存过普通尺寸（或旧值损坏）时跳过写入，避免下次取消最大化回到全屏大小。
fn pending_state(snapshot: Snapshot, previous: Option<WindowState>) -> Option<WindowState> {
    let state = if snapshot.maximized {
        let mut previous = previous?;
        previous.maximized = true;
        previous
    } else {
        WindowState {
            maximized: false,
            ..snapshot.rect
        }
    };
    if state.width < MIN_WIDTH || state.height < MIN_HEIGHT {
        return None;
    }
    Some(state)
}

fn screens(window: &tauri::WebviewWindow) -> Vec<Screen> {
    window
        .available_monitors()
        .unwrap_or_default()
        .into_iter()
        .map(|m| {
            let position = m.position();
            let size = m.size();
            (position.x, position.y, size.width, size.height)
        })
        .collect()
}

fn snapshot(window: &tauri::WebviewWindow) -> Option<Snapshot> {
    let position = window.outer_position().ok()?;
    let size = window.outer_size().ok()?;
    Some(Snapshot {
        rect: WindowState {
            x: position.x,
            y: position.y,
            width: size.width,
            height: size.height,
            maximized: false,
        },
        maximized: window.is_maximized().unwrap_or(false),
    })
}

pub fn restore(app: &AppHandle) {
    if crate::is_smoke() || crate::measure_idle() {
        return;
    }
    let Ok(dir) = crate::profiles::directory(app) else {
        return;
    };
    let Ok(raw) = std::fs::read_to_string(dir.join(FILE)) else {
        return;
    };
    let Ok(saved) = serde_json::from_str::<WindowState>(&raw) else {
        return;
    };
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    let Some(state) = restore_rect(&saved, &screens(&window)) else {
        return;
    };
    // 先把尺寸收缩到屏幕内，再调整位置；顺序反过来时系统可能按旧尺寸夹断位置。
    let _ = window.set_size(tauri::PhysicalSize::new(state.width, state.height));
    let _ = window.set_position(tauri::PhysicalPosition::new(state.x, state.y));
    if state.maximized {
        let _ = window.maximize();
    }
}

struct Job {
    path: PathBuf,
    snapshot: Snapshot,
    // 快照序号单调递增。后台写盘可能晚于关闭/退出时的同步写盘完成，
    // 写入前比较已落盘序号并丢弃旧快照，避免旧位置覆盖刚保存的新位置。
    seq: u64,
}

struct Queue {
    job: Option<Job>,
    due: Option<Instant>,
    // 后台线程已取走任务但尚未写完。退出路径需要等待它结束才能保证文件完整。
    inflight: bool,
}

static QUEUE: Mutex<Queue> = Mutex::new(Queue {
    job: None,
    due: None,
    inflight: false,
});
static WAKE: Condvar = Condvar::new();
// 任务完成通知，与 WAKE 分开避免唤醒等待节拍的后台线程。
static DONE: Condvar = Condvar::new();
static WORKER: OnceLock<()> = OnceLock::new();
static NEXT_SEQ: AtomicU64 = AtomicU64::new(1);
// 后台写入与退出时的同步写入串行化，保证最后落盘的是最新状态。
// 同时记录已处理的最新快照（路径、序号），只在持有 WRITE 时读写；
// 路径用于测试临时目录隔离，实际只有一个窗口状态文件。
static WRITE: Mutex<Option<(PathBuf, u64)>> = Mutex::new(None);

fn next_seq() -> u64 {
    NEXT_SEQ.fetch_add(1, Ordering::Relaxed)
}

fn write_snapshot(path: &Path, snapshot: Snapshot, seq: u64) {
    let mut written = WRITE.lock().unwrap_or_else(|e| e.into_inner());
    // 较早的快照可能因为后台调度晚到；已经有更新的快照处理过就不再覆盖。
    if written
        .as_ref()
        .is_some_and(|(last_path, last_seq)| last_path == path && seq < *last_seq)
    {
        return;
    }
    let previous = std::fs::read_to_string(path)
        .ok()
        .and_then(|raw| serde_json::from_str::<WindowState>(&raw).ok());
    if let Some(state) = pending_state(snapshot, previous) {
        // 窗口状态只有几十字节，后台线程直接原子替换；进程随后崩溃也保留最近一次可用的位置。
        let _ = crate::profiles::save(path, &state);
    }
    *written = Some((path.to_path_buf(), seq));
}

fn worker() {
    loop {
        let job = {
            let mut queue = QUEUE.lock().unwrap_or_else(|e| e.into_inner());
            loop {
                match queue.due {
                    None => queue = WAKE.wait(queue).unwrap_or_else(|e| e.into_inner()),
                    Some(due) => {
                        let now = Instant::now();
                        if now >= due {
                            queue.due = None;
                            let job = queue.job.take();
                            queue.inflight = job.is_some();
                            break job;
                        }
                        let (next, _) = WAKE
                            .wait_timeout(queue, due - now)
                            .unwrap_or_else(|e| e.into_inner());
                        queue = next;
                    }
                }
            }
        };
        if let Some(job) = job {
            write_snapshot(&job.path, job.snapshot, job.seq);
            let mut queue = QUEUE.lock().unwrap_or_else(|e| e.into_inner());
            queue.inflight = false;
            DONE.notify_all();
        }
    }
}

fn enqueue(path: PathBuf, snapshot: Snapshot) {
    WORKER.get_or_init(|| {
        let _ = std::thread::Builder::new()
            .name("window-state".into())
            .spawn(worker);
    });
    let mut queue = QUEUE.lock().unwrap_or_else(|e| e.into_inner());
    queue.job = Some(Job {
        path,
        snapshot,
        seq: next_seq(),
    });
    // 节流而不是每次事件都落盘：拖动期间每 400 ms 至多写一次，停止后写最后位置。
    if queue.due.is_none() {
        queue.due = Some(Instant::now() + SAVE_INTERVAL);
    }
    WAKE.notify_one();
}

fn snapshot_path(app: &AppHandle) -> Option<(PathBuf, Snapshot)> {
    let window = app.get_webview_window("main")?;
    if window.is_minimized().unwrap_or(false) || window.is_fullscreen().unwrap_or(false) {
        return None;
    }
    let dir = crate::profiles::directory(app).ok()?;
    Some((dir.join(FILE), snapshot(&window)?))
}

// 移动和缩放事件只更新内存中的待写状态，由后台线程限频落盘。
pub fn remember(app: &AppHandle) {
    if crate::is_smoke() || crate::measure_idle() {
        return;
    }
    if let Some((path, snapshot)) = snapshot_path(app) {
        enqueue(path, snapshot);
    }
}

// 关闭、销毁和退出路径同步写一次，确保进程结束前最新状态已经落盘。
// 关闭按钮可能只是隐藏到托盘：优先写当前窗口；窗口已销毁时退回写队列中最后的状态。
pub fn flush(app: &AppHandle) {
    if crate::is_smoke() || crate::measure_idle() {
        return;
    }
    let fresh = snapshot_path(app);
    let queued = {
        let mut queue = QUEUE.lock().unwrap_or_else(|e| e.into_inner());
        queue.due = None;
        queue.job.take()
    };
    match fresh {
        Some((path, snapshot)) => write_snapshot(&path, snapshot, next_seq()),
        None => match queued {
            Some(job) => write_snapshot(&job.path, job.snapshot, job.seq),
            // 没有可写内容时等待后台任务结束，避免进程退出时留下写到一半的状态文件。
            None => {
                let mut queue = QUEUE.lock().unwrap_or_else(|e| e.into_inner());
                while queue.inflight {
                    queue = DONE.wait(queue).unwrap_or_else(|e| e.into_inner());
                }
            }
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn state(x: i32, y: i32, width: u32, height: u32) -> WindowState {
        WindowState {
            x,
            y,
            width,
            height,
            maximized: false,
        }
    }

    #[test]
    fn off_screen_or_too_small_state_is_ignored() {
        let monitor = [(0, 0, 1440, 900), (-1920, 0, 1920, 1080)];
        assert!(restore_rect(&state(100, 100, 1040, 680), &monitor).is_some());
        assert!(restore_rect(&state(-1500, 80, 1040, 680), &monitor).is_some());
        assert!(restore_rect(&state(-1000, 80, 1040, 680), &monitor).is_some());
        assert!(restore_rect(&state(3000, 3000, 1040, 680), &monitor).is_none());
        assert!(restore_rect(&state(-3000, 0, 1040, 680), &monitor).is_none());
        assert!(restore_rect(&state(100, 100, 319, 680), &monitor).is_none());
        assert!(restore_rect(&state(100, 100, 1040, 239), &monitor).is_none());
        assert!(restore_rect(&state(100, 100, 1040, 680), &[]).is_none());
    }

    #[test]
    fn oversized_window_is_clamped_into_largest_overlapping_screen() {
        let laptop = [(0, 0, 1440, 900)];
        let saved = state(-200, -100, 3000, 2000);
        assert_eq!(restore_rect(&saved, &laptop), Some(state(0, 0, 1440, 900)));
        // 损坏状态里的超大尺寸按 i64 计算重叠，不能被 i32 回绕后误判为完全离屏。
        let huge = state(-2_000_000_000, -2_000_000_000, u32::MAX, u32::MAX);
        assert_eq!(restore_rect(&huge, &laptop), Some(state(0, 0, 1440, 900)));

        // 旧窗口跨两块屏幕时放在重叠面积更大的那一块，而不是留在左屏只露一点。
        let dual = [(0, 0, 1440, 900), (1440, 0, 1920, 1080)];
        let stretched = WindowState {
            x: 1400,
            y: 200,
            width: 1200,
            height: 600,
            maximized: true,
        };
        assert_eq!(
            restore_rect(&stretched, &dual),
            Some(WindowState {
                x: 1440,
                ..stretched
            })
        );
    }

    #[test]
    fn maximized_state_keeps_previous_normal_rect() {
        let normal = state(100, 80, 1040, 680);
        let fullscreen = Snapshot {
            rect: state(0, 0, 1728, 1117),
            maximized: true,
        };
        assert_eq!(
            pending_state(fullscreen, Some(normal)),
            Some(WindowState {
                maximized: true,
                ..normal
            })
        );
        // 没有普通尺寸可复用时跳过写入，避免把全屏尺寸当成普通尺寸保存。
        assert_eq!(pending_state(fullscreen, None), None);

        let resized = state(120, 90, 1200, 760);
        assert_eq!(
            pending_state(
                Snapshot {
                    rect: resized,
                    maximized: false
                },
                Some(normal)
            ),
            Some(resized)
        );
        assert_eq!(
            pending_state(
                Snapshot {
                    rect: state(120, 90, MIN_WIDTH - 1, 760),
                    maximized: false
                },
                Some(normal)
            ),
            None
        );
    }

    #[test]
    fn write_merges_maximized_flag_with_saved_normal_rect() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(FILE);
        let normal = state(100, 80, 1040, 680);
        write_snapshot(
            &path,
            Snapshot {
                rect: normal,
                maximized: false,
            },
            1,
        );
        let read = || {
            serde_json::from_str::<WindowState>(&std::fs::read_to_string(&path).unwrap()).unwrap()
        };
        assert_eq!(read(), normal);

        let fullscreen = Snapshot {
            rect: state(0, 0, 1728, 1117),
            maximized: true,
        };
        write_snapshot(&path, fullscreen, 2);
        assert_eq!(
            read(),
            WindowState {
                maximized: true,
                ..normal
            }
        );

        let restored = Snapshot {
            rect: state(140, 90, 1200, 760),
            maximized: false,
        };
        write_snapshot(&path, restored, 3);
        assert_eq!(
            read(),
            WindowState {
                maximized: false,
                ..restored.rect
            }
        );
        // 较早的拖动快照晚到时不能覆盖已经保存的新位置。
        write_snapshot(
            &path,
            Snapshot {
                rect: normal,
                maximized: false,
            },
            1,
        );
        assert_eq!(
            read(),
            WindowState {
                maximized: false,
                ..restored.rect
            }
        );
    }

    #[test]
    fn state_round_trips_and_missing_maximized_defaults_false() {
        let saved = WindowState {
            x: 120,
            y: 80,
            width: 1040,
            height: 680,
            maximized: true,
        };
        let json = serde_json::to_string(&saved).unwrap();
        assert_eq!(serde_json::from_str::<WindowState>(&json).unwrap(), saved);
        let legacy: WindowState =
            serde_json::from_str(r#"{"x":1,"y":2,"width":640,"height":440}"#).unwrap();
        assert!(!legacy.maximized);
    }
}
