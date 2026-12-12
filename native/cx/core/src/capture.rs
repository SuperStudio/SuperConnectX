//! 按原始字节分片。先排空并同步上一片，收到下一片的首个字节后才创建文件。
use anyhow::{ensure, Context, Result};
use std::{
    fs::{File, OpenOptions},
    io::{self, Read, Write},
    path::Path,
    sync::atomic::{AtomicBool, Ordering},
    time::{Duration, Instant},
};
pub fn create(path: &Path) -> io::Result<File> {
    let mut options = OpenOptions::new();
    options.create_new(true).write(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    options.open(path)
}
fn create_fragment(path: &Path, part: u64) -> Result<File> {
    let mut name = path.as_os_str().to_owned();
    if part > 0 {
        name.push(format!(".{part}"));
    }
    create(Path::new(&name)).with_context(|| format!("无法新建日志 {:?}", name))
}

pub struct Limit {
    pub duration: Option<Duration>,
    pub max: u64,
    pub split: u64,
}
pub fn record(
    mut input: impl Read,
    path: &Path,
    replay: bool,
    limit: Limit,
    stop: &AtomicBool,
) -> Result<(u64, u64)> {
    let Limit {
        duration,
        max,
        split,
    } = limit;
    ensure!(max > 0 && split > 0, "分片及总字节上限必须大于零");
    ensure!(!replay || duration.is_none(), "标准输入回放不支持限时");
    let mut output = create_fragment(path, 0)?;
    let start = Instant::now();
    let mut buffer = [0u8; 65536];
    let mut total = 0u64;
    let mut part = 0u64;
    eprintln!("采集已就绪");
    while !stop.load(Ordering::Relaxed) && total < max {
        if duration.is_some_and(|limit| start.elapsed() >= limit) {
            break;
        }
        // 限制本次读取长度，不多读下一帧，也不预先创建空分片。
        let left = (max - total).min(split - total % split);
        let size = left.min(buffer.len() as u64) as usize;
        let n = match input.read(&mut buffer[..size]) {
            Ok(0) if replay => break,
            Ok(0) => anyhow::bail!("串口已断开，已写入 {total} 字节"),
            Ok(n) => n,
            Err(e)
                if matches!(
                    e.kind(),
                    io::ErrorKind::TimedOut | io::ErrorKind::Interrupted
                ) =>
            {
                continue
            }
            Err(e) => return Err(e).context("读取采集数据失败"),
        };
        if total / split != part {
            output.sync_data()?;
            part += 1;
            output = create_fragment(path, part)?;
        }
        output.write_all(&buffer[..n])?;
        total += n as u64;
    }
    output.sync_data()?;
    Ok((total, part + 1))
}
