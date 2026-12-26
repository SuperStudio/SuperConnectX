//! 单文件 CLI。离线分支优先返回，不初始化 GUI、串口、配置目录或网络。
mod args;
mod background;
mod bench;
mod config;
mod device;
mod discover;
mod editor;
mod events;
mod instruments;
mod network;
mod request;
mod script;
mod update;

use anyhow::{Context, Result};
use args::{Action, BenchCommand, Cli, CoreCommand};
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
    if events::enabled() {
        events::emit("result", value, 0, "")?;
    } else if json {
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
fn parse() -> Result<Cli> {
    let mut argv: Vec<_> = std::env::args_os().collect();
    let definition = Cli::command();
    // 将简写规范化为 open，保留全局选项及路径中的空格。
    let mut index = 1;
    let mut root = None;
    while let Some(arg) = argv.get(index) {
        let a = arg.to_string_lossy();
        if a == "--config-dir" {
            root = argv.get(index + 1).map(PathBuf::from);
            index += 2;
            continue;
        }
        if let Some(dir) = a.strip_prefix("--config-dir=") {
            root = Some(PathBuf::from(dir));
        }
        if matches!(a.as_ref(), "--json" | "--json-v2" | "--non-interactive")
            || a.starts_with("--config-dir=")
        {
            index += 1;
            continue;
        }
        break;
    }
    let name = argv
        .get(index)
        .and_then(|a| a.to_str())
        .unwrap_or("cx")
        .to_owned();
    if argv
        .iter()
        .skip(1)
        .take_while(|a| *a != "--")
        .any(|a| a == "--json-v2")
    {
        let _ = events::COMMAND.set(if name.starts_with('-') {
            "version".into()
        } else {
            name.clone()
        });
    }
    // 旧命令不能退化为同名连接简写，否则旧脚本可能意外打开设备。
    if name == "gui" {
        return Err(invalid("旧版 gui 命令已移除，请用 cx ps --json 和 cx send --session ID，详见 cx guide sessions"));
    }
    if let Some(arg) = argv.get(index) {
        let a = arg.to_string_lossy();
        if !a.starts_with('-') && a != "help" && definition.find_subcommand(a.as_ref()).is_none() {
            // 全局配置目录也可写在连接简写之后。
            for (i, arg) in argv
                .iter()
                .enumerate()
                .skip(index + 1)
                .take_while(|(_, v)| *v != "--")
            {
                if arg == "--config-dir" {
                    root = argv.get(i + 1).map(PathBuf::from);
                } else if let Some(dir) = arg.to_string_lossy().strip_prefix("--config-dir=") {
                    root = Some(PathBuf::from(dir));
                }
            }
            let id = a.to_ascii_uppercase();
            let n = id.strip_prefix("COM").unwrap_or(&id);
            if !(a.starts_with("/dev/")
                || (!n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()))
                || scx_core::preferences::profile(&device::paths(root)?.0, &a)
                    .map_err(|e| problem(3, e))?
                    .is_some())
            {
                if a.len() > 256 {
                    return Err(invalid("UNKNOWN_COMMAND 未知命令"));
                }
                let similar = definition
                    .get_subcommands()
                    .map(|c| c.get_name())
                    .min_by_key(|cmd| strsim::levenshtein(&a, cmd))
                    .unwrap_or("help");
                return Err(invalid(format!(
                    "UNKNOWN_COMMAND 未知命令，是否想用 cx {similar}？输入 cx --help 查看帮助"
                )));
            }
            argv.insert(index, "open".into())
        }
    }
    // 会话 ID 已承担目标角色。占住原位置，使额外设备参数被 clap 拒绝。
    if name == "send"
        && argv[index + 1..]
            .iter()
            .take_while(|s| *s != "--")
            .any(|s| s == "--session" || s.to_string_lossy().starts_with("--session="))
    {
        argv.insert(index + 1, "@session".into());
    }
    match Cli::try_parse_from(argv) {
        Ok(cli) => Ok(cli),
        Err(e) if e.use_stderr() && events::enabled() => {
            Err(invalid("参数无效，请查看对应命令的 --help"))
        }
        Err(e) => e.exit(),
    }
}
fn run_bench(command: BenchCommand, config_dir: Option<PathBuf>, json: bool) -> Result<u8> {
    match command {
        BenchCommand::Mock { file, port } => bench::mock(file, port, json)?,
        BenchCommand::Replay {
            file,
            script,
            speed,
        } => bench::replay(file, script, speed, json)?,
        BenchCommand::Capture {
            port,
            output,
            script: source,
            var,
            duration,
        } => {
            bench::check_target(&port)?;
            if let Some(file) = source {
                return script::execute(
                    config_dir,
                    port,
                    file,
                    var,
                    script::Run {
                        count: 1,
                        dry: false,
                        json,
                        mode: bench::Mode::Capture(output),
                    },
                );
            }
            return bench::listen(config_dir, port, output, duration, json);
        }
        BenchCommand::Stress {
            port,
            file,
            var,
            duration,
            interval,
            report_every,
            continue_on_error,
            dry_run,
        } => {
            let mode = bench::Mode::Stress(bench::Stress::new(
                duration,
                interval,
                report_every,
                continue_on_error,
            )?);
            return script::execute(
                config_dir,
                port,
                file,
                var,
                script::Run {
                    count: 1,
                    dry: dry_run,
                    json,
                    mode,
                },
            );
        }
        BenchCommand::Script {
            port,
            file,
            var,
            count,
            dry_run,
        } => return script::run(config_dir, port, file, var, count.get(), dry_run, json),
        BenchCommand::SendFile {
            port,
            file,
            chunk,
            delay_ms,
            dry_run,
        } => return script::send_file(config_dir, port, file, chunk, delay_ms, dry_run, json),
        BenchCommand::Trace {
            files,
            compare,
            ignore_time,
        } => {
            if files.len() > 32 {
                return Err(invalid("最多 32 份日志"));
            }
            let mut contents = Vec::new();
            let mut remaining = 8 * 1024 * 1024;
            for path in files {
                use std::io::Read;
                let mut text = String::new();
                std::fs::File::open(path)?
                    .take(remaining + 1)
                    .read_to_string(&mut text)?;
                remaining = remaining
                    .checked_sub(text.len() as u64)
                    .ok_or_else(|| invalid("日志合计超过 8 MiB"))?;
                contents.push(text);
            }
            let result = scx_core::lab::trace(&contents, compare, ignore_time).map_err(invalid)?;
            output(json, result.clone(), serde_json::to_string_pretty(&result)?)?;
        }
        BenchCommand::Frame {
            hex,
            header,
            length_at,
            little,
            crc,
        } => {
            let result = scx_core::lab::frame(&hex, &header, length_at, little, crc.as_deref())
                .map_err(invalid)?;
            output(json, result.clone(), serde_json::to_string_pretty(&result)?)?;
        }
        BenchCommand::Modbus {
            address,
            function,
            start,
            count,
            reply,
        } => {
            let result = scx_core::lab::modbus(address, function, start, count, reply.as_deref())
                .map_err(invalid)?;
            output(json, result.clone(), serde_json::to_string_pretty(&result)?)?;
        }
    }
    Ok(0)
}

fn run(cli: Cli) -> Result<u8> {
    let json = cli.json || cli.json_v2;
    if cli.version || matches!(cli.command, Some(Action::Version)) {
        output(json, version(), version_text())?;
        return Ok(0);
    }
    let command = match cli.command {
        Some(Action::Version) => unreachable!(),
        Some(Action::Instruments(command)) => {
            return instruments::run(command, cli.config_dir, json)
        }
        Some(Action::Bench(command)) => return run_bench(command, cli.config_dir, json),
        Some(Action::Core(command)) => command,
        None => {
            if cli.json_v2 {
                discover::describe(None, true)?;
            } else if io::stdin().is_terminal()
                && io::stdout().is_terminal()
                && !json
                && !cli.non_interactive
            {
                device::list(cli.config_dir, None, true, false, true)?;
            } else {
                Cli::command().print_help().context("打印帮助失败")?;
            }
            return Ok(0);
        }
    };
    match command {
        CoreCommand::Config {
            kind,
            action,
            name,
            yes,
        } => config::run(cli.config_dir, kind, action, name, yes, json)?,
        CoreCommand::Completion { shell } => {
            let mut buf = Vec::new();
            clap_complete::generate(shell, &mut Cli::command(), "cx", &mut buf);
            let script = String::from_utf8(buf)?;
            if json {
                output(true, json!({"script":script}), "")?;
            } else {
                io::stdout().write_all(script.as_bytes())?;
            }
        }
        CoreCommand::Ssh { destination, port } => {
            if json {
                return Err(invalid("交互 SSH 不支持 JSON 输出"));
            }
            return network::ssh(&destination, port, cli.non_interactive);
        }
        CoreCommand::Guide { topic } => discover::guide(&topic, json)?,
        CoreCommand::Capabilities => discover::describe(None, json)?,
        CoreCommand::Schema { command } => discover::describe(Some(command), json)?,
        CoreCommand::Profile { action, name } => {
            discover::profiles(cli.config_dir, action, name, json)?
        }
        CoreCommand::Update { check, yes } => {
            if cli.non_interactive && !check && !yes {
                return Err(invalid("非交互安装需要 --yes"));
            }
            update::run(check, yes, json)?
        }
        CoreCommand::Crc { algorithm, hex } => {
            let data = wire::parse_hex(&hex).map_err(invalid)?;
            let value = wire::hex(&wire::checksum(&algorithm, &data).map_err(invalid)?);
            output(json, json!({"algorithm":algorithm,"hex":value}), &value)?;
        }
        CoreCommand::Search {
            query,
            file,
            index,
            from_line,
            limit,
        } => {
            let mut hits = 0u64;
            let mut out = io::stdout().lock();
            scx_log_engine::search(
                &file,
                &query,
                index.as_deref(),
                from_line.get(),
                limit.get(),
                |line, offset, bytes, _| {
                    let text = String::from_utf8_lossy(bytes);
                    hits += 1;
                    if cli.json_v2 {
                        events::emit(
                            "item",
                            json!({"line":line,"offset":offset,"text":text}),
                            0,
                            "",
                        )?;
                    } else if json {
                        writeln!(out, "{}", json!({"line":line,"offset":offset,"text":text}))?
                    } else {
                        writeln!(out, "{line}\t{text}")?
                    }
                    Ok(())
                },
            )?;
            if cli.json_v2 {
                events::emit("summary", json!({"completed":hits}), 0, "")?;
            }
        }
        CoreCommand::Index { file, output: path } => {
            let stats = scx_log_engine::build(&file, &path)?;
            output(
                json,
                json!({"bytes":stats.bytes,"lines":stats.lines}),
                format!("{} 行，{} 字节", stats.lines, stats.bytes),
            )?;
        }
        CoreCommand::Ps => background::list(cli.config_dir, json)?,
        CoreCommand::Close { id } => {
            background::control(cli.config_dir, &id, json!("close"), json)?
        }
        CoreCommand::Attach { id } => background::logs(cli.config_dir, &id, 0, true, json)?,
        CoreCommand::Logs { id, tail, follow } => {
            background::logs(cli.config_dir, &id, tail, follow, json)?
        }
        CoreCommand::Wait {
            session,
            expect,
            expect_regex,
            fail_on,
            timeout,
        } => {
            let request = args::Request {
                expect,
                expect_regex,
                fail_on,
                timeout,
                ..Default::default()
            };
            return background::wait(cli.config_dir, &session, request, json);
        }
        CoreCommand::Rec {
            session,
            port,
            output: path,
            duration,
            split,
            max_bytes,
        } => {
            if let Some(id) = session {
                let cmd = match (port.target.as_str(), path) {
                    ("start", Some(p)) => json!({"record":std::path::absolute(p)?}),
                    ("stop", None) => json!("stop"),
                    _ => {
                        return Err(invalid(
                            "用法 rec --session ID start -o 新文件 或 rec --session ID stop",
                        ))
                    }
                };
                background::control(cli.config_dir, &id, cmd, json)?;
                return Ok(0);
            }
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
        CoreCommand::Doctor => {
            let config = device::paths(cli.config_dir)?.0;
            let exe = std::env::current_exe()?;
            let mut v = version();
            v["executable"] = json!(exe);
            v["configDir"] = json!(config);
            v["signedUpdates"] = json!(update::enabled());
            v["managed"] = json!(update::managed(&exe));
            v["sessionMode"] = json!("direct");
            v["backgroundSessions"] = json!(true);
            output(json,v,format!("{}\n程序  {}\n配置  {}\n更新  https://github.com/{REPO}/releases\n签名  {}\n会话  直连、CLI 后台与桌面串口复用（cx ps --json）",version_text(),exe.display(),config.display(),update::enabled()))?;
        }
        CoreCommand::Ls { long, fixture, .. } => {
            device::list(cli.config_dir, fixture, long, json, false)?
        }
        CoreCommand::Info(port) => {
            device::Target::resolve(cli.config_dir, &port, false)?.info(json)?
        }
        CoreCommand::Cmd { action, name } => device::commands(cli.config_dir, json, &action, name)?,
        CoreCommand::Open(mut args) => {
            if args.speed.is_some() {
                args.port.baud = args.speed
            }
            if args.detach {
                return background::launch(cli.config_dir, args.port, json);
            }
            device::interactive(cli.config_dir, args.port, json)?;
        }
        CoreCommand::Send(args) => return device::send(cli.config_dir, args, json),
        CoreCommand::Run {
            port,
            group,
            count,
            dry_run,
            request,
        } => {
            return device::group(
                cli.config_dir,
                port,
                group,
                count.get(),
                dry_run,
                request,
                json,
            )
        }
    }
    Ok(0)
}
fn main() -> ExitCode {
    match parse().and_then(run) {
        Ok(code) => ExitCode::from(code),
        Err(e) => {
            let code = e.downcast_ref::<Code>().map_or(1, |c| c.0);
            if events::enabled() {
                let _ = events::emit("result", json!({}), code, &e.to_string());
            } else {
                eprintln!("cx: {e:#}");
            }
            ExitCode::from(code)
        }
    }
}
