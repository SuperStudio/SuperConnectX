//! 可被中断信号提前结束的帧间延时。
use crate::stopped;
use std::time::{Duration, Instant};

pub fn delay(d: Duration) {
    let start = Instant::now();
    while !stopped() && start.elapsed() < d {
        std::thread::sleep(
            d.saturating_sub(start.elapsed())
                .min(Duration::from_millis(25)),
        )
    }
}
