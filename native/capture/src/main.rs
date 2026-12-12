//! 独立串口采集与离线日志检索。进程只读设备，不依赖 Electron 或 MCP。
use scx_log_engine as logs;

use anyhow::{ensure, Context, Result};
use clap::{Parser, Subcommand};
use std::{
    io::{self, Read, Write},
    num::NonZeroU64,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    time::Duration,
};

#[derive(Parser)]
#[command(version, about = "串口原始字节采集与离线日志搜索")]
struct Cli {
    #[command(subcommand)]
    action: Action,
}

#[derive(Subcommand)]
enum Action {
    /// 采集串口，按 Ctrl+C 停止。输出文件必须不存在。
    Record {
        /// 真实设备路径或 Windows COM 编号。用 - 从标准输入回放。
        #[arg(long)]
        port: String,
        #[arg(long, default_value_t = 115200, value_parser = clap::value_parser!(u32).range(1..))]
        baud: u32,
        #[arg(long)]
        output: PathBuf,
        /// 仅串口模式可用，默认持续采集
        #[arg(long)]
        seconds: Option<NonZeroU64>,
        /// 限制所有分片合计字节数
        #[arg(long)]
        max_bytes: Option<NonZeroU64>,
        /// 按字节分片，后续文件依次加 .1、.2 等后缀
        #[arg(long)]
        split_bytes: Option<NonZeroU64>,
    },
    /// 为已停止写入的文本日志建立索引
    Index {
        file: PathBuf,
        #[arg(long)]
        output: PathBuf,
    },
    /// 按字面量区分大小写搜索，逐行返回 JSON
    Search {
        file: PathBuf,
        #[arg(allow_hyphen_values = true)]
        query: String,
        #[arg(long)]
        index: Option<PathBuf>,
        #[arg(long, default_value = "1")]
        from_line: NonZeroU64,
        #[arg(long, default_value = "100")]
        limit: NonZeroU64,
    },
}

fn record(
    port: &str,
    baud: u32,
    path: &Path,
    seconds: Option<NonZeroU64>,
    max: u64,
    split: u64,
) -> Result<()> {
    // 在访问硬件前先排除已知的路径冲突。最终仍用 create_new 防止并发覆盖。
    ensure!(!path.try_exists()?, "输出文件已存在，拒绝覆盖");
    let replay = port == "-";
    ensure!(!replay || seconds.is_none(), "标准输入回放不支持 --seconds");
    let input: Box<dyn Read> = if replay {
        Box::new(io::stdin().lock())
    } else {
        // macOS 伪终端不支持设置硬件波特率，传 0 让 serialport 跳过 IOSSIOSPEED。
        // 仅识别系统分配的 /dev/ttysNNN，真实 USB 串口仍严格使用用户指定的速度。
        #[cfg(target_os = "macos")]
        let baud = if port
            .strip_prefix("/dev/ttys")
            .is_some_and(|id| !id.is_empty() && id.bytes().all(|b| b.is_ascii_digit()))
        {
            0
        } else {
            baud
        };
        serialport::new(port, baud)
            .timeout(Duration::from_millis(100))
            .open()
            .with_context(|| format!("无法打开串口 {port}"))?
    };
    let stop = Arc::new(AtomicBool::new(false));
    if !replay {
        // 串口读超时后检查信号，退出前同步落盘。标准输入使用系统默认信号行为。
        let flag = stop.clone();
        ctrlc::set_handler(move || flag.store(true, Ordering::Relaxed))?;
    }
    let (total, files) = scx_core::capture::record(
        input,
        path,
        replay,
        scx_core::capture::Limit {
            duration: seconds.map(|s| Duration::from_secs(s.get())),
            max,
            split,
        },
        &stop,
    )?;
    println!("{}", serde_json::json!({"bytes":total,"files":files}));
    Ok(())
}

fn main() -> Result<()> {
    match Cli::parse().action {
        Action::Record {
            port,
            baud,
            output,
            seconds,
            max_bytes,
            split_bytes,
        } => record(
            &port,
            baud,
            &output,
            seconds,
            max_bytes.map_or(u64::MAX, NonZeroU64::get),
            split_bytes.map_or(u64::MAX, NonZeroU64::get),
        ),
        Action::Index { file, output } => {
            let stats = logs::build(&file, &output)?;
            println!(
                "{}",
                serde_json::json!({"bytes":stats.bytes,"lines":stats.lines})
            );
            Ok(())
        }
        Action::Search {
            file,
            query,
            index,
            from_line,
            limit,
        } => {
            let mut output = io::stdout().lock();
            logs::search(
                &file,
                &query,
                index.as_deref(),
                from_line.get(),
                limit.get(),
                |line, offset, bytes, _| {
                    let item = serde_json::json!({"line":line,"offset":offset,"text":String::from_utf8_lossy(bytes)});
                    writeln!(output, "{item}")?;
                    Ok(())
                },
            )
        }
    }
}
