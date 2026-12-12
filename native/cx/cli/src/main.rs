//! 单文件 CLI。离线分支优先返回，不初始化 GUI、串口、配置目录或网络。
mod args;
mod device;
mod update;

use anyhow::{Context, Result};
use args::{Action, Cli};
use clap::{CommandFactory, Parser};
use scx_core::{capture, wire};
use serde_json::{json, Value};
use std::{
    io::{self, IsTerminal, Write},
    path::PathBuf,
    process::ExitCode,
    sync::atomic::{AtomicBool, Ordering},
};

const VERSION: &str = env!("CARGO_PKG_VERSION");
const REPO: &str = env!("CX_REPO");
static STOP: AtomicBool = AtomicBool::new(false);

#[derive(Debug)]
struct Code(u8, String);
impl std::fmt::Display for Code {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.1)
    }
}
impl std::error::Error for Code {}
fn problem(code: u8, msg: impl ToString) -> anyhow::Error {
    Code(code, msg.to_string()).into()
}
fn invalid(s: impl ToString) -> anyhow::Error {
    problem(2, s)
}
fn stopped() -> bool {
    STOP.load(Ordering::Relaxed)
}
fn signals() -> Result<()> {
    ctrlc::set_handler(|| STOP.store(true, Ordering::Relaxed))?;
    Ok(())
}
fn output(json: bool, value: Value, text: impl std::fmt::Display) -> Result<()> {
    let mut out = io::stdout().lock();
    if json {
        writeln!(out, "{value}")?
    } else {
        writeln!(out, "{text}")?
    }
    Ok(())
}
fn version() -> Value {
    json!({"name":"cx","version":VERSION,"target":env!("CX_TARGET"),"arch":std::env::consts::ARCH,
    "os":std::env::consts::OS,"builtAt":env!("CX_BUILD_TIME"),"commit":env!("CX_REVISION"),
    "compiler":env!("CX_RUSTC"),"repository":REPO})
}
fn version_text() -> String {
    format!(
        "cx {VERSION}\n目标  {}\n编译  {} UTC\n提交  {}\n工具  {}",
        env!("CX_TARGET"),
        env!("CX_BUILD_TIME").trim_end_matches('Z'),
        env!("CX_REVISION"),
        env!("CX_RUSTC")
    )
}
fn parse() -> Cli {
    let mut argv: Vec<_> = std::env::args_os().collect();
    let definition = Cli::command();
    // 将简写规范化为 open，保留全局选项及路径中的空格。
    let mut index = 1;
    while let Some(arg) = argv.get(index) {
        let a = arg.to_string_lossy();
        if a == "--config-dir" {
            index += 2;
            continue;
        }
        if a == "--json" || a.starts_with("--config-dir=") {
            index += 1;
            continue;
        }
        if !a.starts_with('-') && a != "help" && definition.find_subcommand(a.as_ref()).is_none() {
            argv.insert(index, "open".into())
        }
        break;
    }
    Cli::parse_from(argv)
}
fn run(cli: Cli) -> Result<u8> {
    let json = cli.json;
    if cli.version || matches!(cli.command, Some(Action::Version)) {
        output(json, version(), version_text())?;
        return Ok(0);
    }
    match cli.command {
        Some(Action::Version) => unreachable!(),
        Some(Action::Update { check, yes }) => update::run(check, yes, json)?,
        Some(Action::Crc { algorithm, hex }) => {
            let data = wire::parse_hex(&hex).map_err(invalid)?;
            let value = wire::hex(&wire::checksum(&algorithm, &data).map_err(invalid)?);
            output(json, json!({"algorithm":algorithm,"hex":value}), &value)?;
        }
        Some(Action::Search {
            query,
            file,
            index,
            from_line,
            limit,
        }) => {
            let mut out = io::stdout().lock();
            scx_log_engine::search(
                &file,
                &query,
                index.as_deref(),
                from_line.get(),
                limit.get(),
                |line, offset, bytes, _| {
                    let text = String::from_utf8_lossy(bytes);
                    if json {
                        writeln!(out, "{}", json!({"line":line,"offset":offset,"text":text}))?
                    } else {
                        writeln!(out, "{line}\t{text}")?
                    }
                    Ok(())
                },
            )?;
        }
        Some(Action::Index { file, output: path }) => {
            let stats = scx_log_engine::build(&file, &path)?;
            output(
                json,
                json!({"bytes":stats.bytes,"lines":stats.lines}),
                format!("{} 行，{} 字节", stats.lines, stats.bytes),
            )?;
        }
        Some(Action::Rec {
            port,
            output: path,
            duration,
            split,
            max_bytes,
        }) => {
            let path = path.unwrap_or_else(|| {
                let seconds = std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap_or_default()
                    .as_secs();
                PathBuf::from(format!("cx-{seconds}.log"))
            });
            anyhow::ensure!(!path.try_exists()?, "日志已存在，拒绝覆盖");
            let limit = capture::Limit {
                duration,
                max: max_bytes.unwrap_or(u64::MAX),
                split: split.unwrap_or(u64::MAX),
            };
            let (bytes, files) = if port.target == "-" {
                if duration.is_some() {
                    return Err(invalid("标准输入回放不支持 -t"));
                }
                capture::record(io::stdin().lock(), &path, true, limit, &STOP)?
            } else {
                signals()?;
                let d = device::Target::resolve(cli.config_dir, &port, false)?;
                capture::record(d.open()?, &path, false, limit, &STOP)?
            };
            output(
                json,
                json!({"bytes":bytes,"files":files,"path":path}),
                format!("{} · {bytes} 字节，{files} 个文件", path.display()),
            )?;
        }
        Some(Action::Doctor) => {
            let config = device::paths(cli.config_dir)?.0;
            let exe = std::env::current_exe()?;
            let mut v = version();
            v["executable"] = json!(exe);
            v["configDir"] = json!(config);
            v["signedUpdates"] = json!(update::enabled());
            v["managed"] = json!(update::managed(&exe));
            v["sessionMode"] = json!("direct");
            output(json,v,format!("{}\n程序  {}\n配置  {}\n更新  https://github.com/{REPO}/releases\n签名  {}\n会话  独占直连",version_text(),exe.display(),config.display(),update::enabled()))?;
        }
        Some(Action::Ls { long, fixture, .. }) => {
            device::list(cli.config_dir, fixture, long, json, false)?
        }
        Some(Action::Info(port)) => {
            device::Target::resolve(cli.config_dir, &port, false)?.info(json)?
        }
        Some(Action::Cmd { .. }) => device::commands(cli.config_dir, json)?,
        Some(Action::Open(mut args)) => {
            if args.speed.is_some() {
                args.port.baud = args.speed
            }
            device::interactive(cli.config_dir, args.port, json)?;
        }
        Some(Action::Send(args)) => return device::send(cli.config_dir, args, json),
        Some(Action::Run {
            port,
            group,
            count,
            dry_run,
            until,
            timeout,
        }) => {
            return device::group(
                cli.config_dir,
                port,
                group,
                device::Repeat {
                    count: count.get(),
                    dry_run,
                    until,
                    timeout,
                    json,
                },
            )
        }
        None if io::stdin().is_terminal() && io::stdout().is_terminal() && !json => {
            device::list(cli.config_dir, None, true, false, true)?
        }
        None => {
            Cli::command().print_help().context("打印帮助失败")?;
        }
    }
    Ok(0)
}
fn main() -> ExitCode {
    match run(parse()) {
        Ok(code) => ExitCode::from(code),
        Err(e) => {
            eprintln!("cx: {e:#}");
            ExitCode::from(e.downcast_ref::<Code>().map_or(1, |c| c.0))
        }
    }
}
