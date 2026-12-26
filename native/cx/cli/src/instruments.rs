//! 独立直连任务。先离线校验，再打开链路；默认只读日志和波形永不向设备发送。
use crate::{
    args::{duration, PortArgs},
    device::{paths, Target},
    events, invalid,
    network::Network,
    output, script, signals, stopped, STOP,
};
use anyhow::Result;
use scx_core::{
    automation::{self, Responder, Suite},
    diagnostics, instrument,
    log_template::{self, Template},
    serial::Codec,
    session::Link,
    transfer,
};
use serde_json::json;
use std::{
    io::Read,
    path::PathBuf,
    time::{Duration, Instant},
};
#[derive(clap::Subcommand)]
pub enum Command {
    /// 解析 .scx 或 HEX 文本，默认只处理 RX
    Decode {
        file: PathBuf,
        #[arg(long)]
        protocol: PathBuf,
        #[arg(long)]
        tx: bool,
    },
    /// 对比日志，默认忽略行首时间戳
    Compare {
        normal: PathBuf,
        abnormal: PathBuf,
        #[arg(long)]
        with_time: bool,
    },
    /// 打印通用日志 JSON 模板，提供文件时仅离线校验
    LogTemplate { file: Option<PathBuf> },
    /// 查看模板仪表盘。离线日志或已有会话最近的完整接收行，不写入设备
    Dashboard {
        #[arg(required_unless_present = "session", conflicts_with = "session")]
        files: Vec<PathBuf>,
        #[arg(long)]
        template: PathBuf,
        /// 复用桌面或 CLI 后台会话的完整 ID
        #[arg(long)]
        session: Option<String>,
        /// 每秒刷新一次，有变化才输出，Ctrl+C 停止
        #[arg(long, short, requires = "session", conflicts_with = "files")]
        follow: bool,
    },
    /// 按相同标记对齐日志，列出脱敏时间线与异常上下文
    Align {
        #[arg(required = true)]
        files: Vec<PathBuf>,
        #[arg(long, default_value = "")]
        anchor: String,
        #[arg(long, default_value = "5")]
        context: usize,
        /// 只读日志模板 JSON，可用 cx log-template 生成
        #[arg(long)]
        template: Option<PathBuf>,
        /// 只输出行数与分类统计，不输出日志正文和上下文
        #[arg(long, requires = "template", conflicts_with = "context")]
        summary: bool,
    },
    /// 导出脱敏诊断 ZIP。默认接收 3 秒，--log 只读本地文件
    Diagnose {
        #[command(flatten)]
        port: PortArgs,
        #[arg(short, long)]
        output: PathBuf,
        #[arg(long)]
        log: bool,
        /// 采集前校验的只读日志模板 JSON
        #[arg(long)]
        template: Option<PathBuf>,
        #[arg(long,value_parser=duration,default_value="3s")]
        duration: Duration,
    },
    /// 被动读取，统计应用读取频率、间隔、吞吐量和 RX 字节分布
    Traffic {
        #[command(flatten)]
        port: PortArgs,
        #[arg(long,value_parser=duration,default_value="3s")]
        duration: Duration,
    },
    /// 对 JSON 数值数组进行离线频谱分析，rate 是每通道采样率 Hz
    Spectrum {
        file: PathBuf,
        #[arg(long)]
        rate: f64,
    },
    /// 按字段连续输出数值。CSV 列从 1 起算
    Waveform {
        #[command(flatten)]
        port: PortArgs,
        #[arg(long, value_delimiter = ',', required_unless_present = "protocol")]
        fields: Vec<String>,
        #[arg(long,value_parser=["text","u8","i8","u16","i16","u32","i32","f32","f64","just-float"],default_value="text")]
        format: String,
        #[arg(long, requires = "format")]
        big_endian: bool,
        #[arg(long,conflicts_with_all=["fields","format","big_endian"])]
        protocol: Option<PathBuf>,
        #[arg(long,value_parser=duration)]
        duration: Option<Duration>,
    },
    /// 两个串口、TCP 或 UDP 目标之间双向转发
    Bridge {
        #[command(flatten)]
        port: PortArgs,
        peer: String,
        #[arg(long)]
        peer_baud: Option<u32>,
        #[arg(long,value_parser=duration)]
        duration: Option<Duration>,
    },
    /// 运行多规则应答。达到次数上限或 Ctrl+C 后退出
    Respond {
        #[command(flatten)]
        port: PortArgs,
        file: PathBuf,
        #[arg(long,value_parser=duration)]
        duration: Option<Duration>,
        #[arg(long)]
        dry_run: bool,
    },
    /// 执行多用例测试套件并记录判定
    Suite {
        #[command(flatten)]
        port: PortArgs,
        file: PathBuf,
        #[arg(long, default_value = "")]
        sn: String,
        #[arg(long, default_value = "")]
        firmware: String,
        #[arg(long)]
        dry_run: bool,
    },
    /// 查询最近 100 份测试报告
    Report {
        #[arg(value_parser=["history"])]
        view: String,
    },
    /// 等待接收端发送 C 后传输单个文件（CRC 模式）
    Xmodem {
        #[command(flatten)]
        port: PortArgs,
        file: PathBuf,
    },
    /// 传输单个文件，结束后发空文件头
    Ymodem {
        #[command(flatten)]
        port: PortArgs,
        file: PathBuf,
    },
}
fn bytes(path: &PathBuf) -> Result<Vec<u8>> {
    let mut data = vec![];
    std::fs::File::open(path)?
        .take(16 * 1024 * 1024 + 1)
        .read_to_end(&mut data)?;
    if data.len() > 16 * 1024 * 1024 {
        return Err(invalid("文件超过 16 MiB"));
    }
    Ok(data)
}
fn content(path: &PathBuf) -> Result<String> {
    String::from_utf8(bytes(path)?).map_err(invalid)
}
fn parse<T: serde::de::DeserializeOwned>(path: &PathBuf) -> Result<T> {
    serde_json::from_slice(&bytes(path)?).map_err(invalid)
}
fn load_template(path: &PathBuf) -> Result<Template> {
    let mut raw = String::new();
    std::fs::File::open(path)?
        .take(log_template::MAX_BYTES as u64 + 1)
        .read_to_string(&mut raw)
        .map_err(invalid)?;
    Template::parse(&raw).map_err(invalid)
}
fn target(root: Option<PathBuf>, port: &PortArgs, dry: bool) -> Result<Target> {
    if port.target.to_ascii_lowercase().starts_with("telnet://") {
        return Err(invalid("此工具不支持 Telnet"));
    }
    let mut t = script::target(root, port, dry)?;
    t.prefs.params.hex_display_mode = false;
    Ok(t)
}
fn connect(t: &Target) -> Result<Box<dyn Link>> {
    if t.source == "network" {
        Ok(Box::new(Network::connect(t)?))
    } else {
        Ok(Box::new(t.open()?))
    }
}
fn receive(
    t: &Target,
    d: Option<Duration>,
    mut line: impl FnMut(&str) -> Result<()>,
) -> Result<()> {
    let mut codec = Codec::new(&t.prefs.params).map_err(invalid)?;
    let mut link = connect(t)?;
    let start = Instant::now();
    let mut buf = [0; 8192];
    let mut partial = Vec::new();
    while !stopped() && d.is_none_or(|limit| start.elapsed() < limit) {
        let n = match link.read(&mut buf) {
            Ok(0) => break,
            Ok(n) => n,
            Err(e)
                if matches!(
                    e.kind(),
                    std::io::ErrorKind::WouldBlock
                        | std::io::ErrorKind::TimedOut
                        | std::io::ErrorKind::Interrupted
                ) =>
            {
                continue
            }
            Err(e) => return Err(e.into()),
        };
        for &b in codec.display(&buf[..n]) {
            if matches!(b, 10 | 13) {
                if !partial.is_empty() {
                    line(&String::from_utf8_lossy(&partial))?;
                    partial.clear()
                }
            } else if partial.len() >= 65536 {
                return Err(invalid("接收行超过 64 KiB"));
            } else {
                partial.push(b)
            }
        }
    }
    if !partial.is_empty() {
        line(&String::from_utf8_lossy(&partial))?
    }
    Ok(())
}
fn log_files(files: Vec<PathBuf>) -> Result<Vec<String>> {
    let mut data = vec![];
    let mut size = 0;
    for file in files {
        let text = content(&file)?;
        size += text.len();
        if size > 8 * 1024 * 1024 || data.len() >= 32 {
            return Err(invalid("总计最多 32 份日志 / 8 MiB"));
        }
        data.push(text)
    }
    Ok(data)
}

fn session_dashboard(
    root: Option<PathBuf>,
    id: &str,
    template: &Template,
    follow: bool,
    json: bool,
) -> Result<u8> {
    if !scx_core::local::valid_id(id) {
        return Err(invalid("无效会话 ID"));
    }
    let dir = scx_core::local::runtime(&paths(root)?.0, false)?;
    if follow {
        signals()?;
    }
    let mut previous = None;
    loop {
        let data =
            scx_core::local::dashboard(&dir, id, template).map_err(|e| crate::problem(3, e))?;
        if previous.as_ref() != Some(&data) {
            if events::enabled() && follow {
                events::emit("item", data.clone(), 0, "")?;
            } else {
                output(json, data.clone(), serde_json::to_string_pretty(&data)?)?;
            }
            previous = Some(data);
        }
        if !follow {
            return Ok(0);
        }
        for _ in 0..10 {
            if stopped() {
                if events::enabled() {
                    events::emit("summary", json!({"stopped":true}), 0, "")?;
                }
                return Ok(0);
            }
            std::thread::sleep(Duration::from_millis(100));
        }
    }
}

pub fn run(cmd: Command, root: Option<PathBuf>, json: bool) -> Result<u8> {
    let y = matches!(cmd, Command::Ymodem { .. });
    let mut code = 0;
    let value = match cmd {
        Command::Decode { file, protocol, tx } => {
            let template = parse(&protocol)?;
            let raw = content(&file)?;
            let recording = if raw.trim_start().starts_with('{') {
                Some(serde_json::from_str(&raw).map_err(invalid)?)
            } else {
                None
            };
            instrument::decode(template, recording, &raw, tx).map_err(invalid)?
        }
        Command::Compare {
            normal,
            abnormal,
            with_time,
        } => {
            let rows =
                scx_core::lab::trace(&[content(&normal)?, content(&abnormal)?], true, !with_time)
                    .map_err(invalid)?;
            json!({"first":rows.get(0),"differences":rows})
        }
        Command::LogTemplate { file } => match file {
            Some(path) => load_template(&path)?.check(),
            None => serde_json::from_str(log_template::EXAMPLE)?,
        },
        Command::Dashboard {
            files,
            session,
            template,
            follow,
        } => {
            let template = load_template(&template)?;
            if !template.has_metrics() {
                return Err(invalid("请在日志模板中配置 metrics 指标"));
            }
            if let Some(id) = session {
                return session_dashboard(root, &id, &template, follow, json);
            }
            diagnostics::dashboard(&log_files(files)?, &template).map_err(invalid)?
        }
        Command::Align {
            files,
            anchor,
            context,
            template,
            summary,
        } => {
            let template = template.as_ref().map(load_template).transpose()?;
            let data = log_files(files)?;
            if let (true, Some(template)) = (summary, template.as_ref()) {
                diagnostics::summarize(&data, &anchor, template)
            } else {
                diagnostics::analyze_with(&data, &anchor, context, template.as_ref())
            }
            .map_err(invalid)?
        }
        Command::Diagnose {
            port,
            output,
            log,
            template,
            duration,
        } => {
            // 串口直连可能切换控制线。无效的外部模板必须在解析目标和打开端口之前退出。
            let template = template.as_ref().map(load_template).transpose()?;
            if output.try_exists()? {
                return Err(invalid("诊断文件已存在"));
            }
            let mut summary = json!({"version":crate::VERSION});
            let text = if log {
                content(&port.target.into())?
            } else {
                let t = target(root, &port, false)?;
                summary["params"] = json!(t.prefs);
                signals()?;
                let mut text = String::new();
                receive(&t, Some(duration), |line| {
                    if text.len() + line.len() >= 8 * 1024 * 1024 {
                        return Err(invalid("诊断超过 8 MiB"));
                    }
                    text.push_str(line);
                    text.push('\n');
                    Ok(())
                })?;
                text
            };
            let data =
                diagnostics::analyze_with(&[text], "", 5, template.as_ref()).map_err(invalid)?;
            diagnostics::archive(&output, &data, &summary).map_err(anyhow::Error::msg)?;
            json!({"path":output,"events":data["events"].as_array().unwrap().len()})
        }
        Command::Spectrum { file, rate } => {
            let data: Vec<f64> = parse(&file)?;
            scx_core::scope::analyze(&data, rate, None).map_err(invalid)?
        }
        Command::Traffic { port, duration } => {
            let t = target(root, &port, false)?;
            let mut stats = scx_core::scope::Traffic::default();
            signals()?;
            let mut link = connect(&t)?;
            let now = Instant::now();
            let mut buf = [0; 65536];
            while !stopped() && now.elapsed() < duration {
                match link.read(&mut buf) {
                    Ok(0) => break,
                    Ok(n) => stats.input(now.elapsed().as_micros() as u64, &buf[..n]),
                    Err(e)
                        if matches!(
                            e.kind(),
                            std::io::ErrorKind::TimedOut
                                | std::io::ErrorKind::WouldBlock
                                | std::io::ErrorKind::Interrupted
                        ) =>
                    {
                        continue
                    }
                    Err(e) => return Err(e.into()),
                }
            }
            let mut metrics = stats.drain(now.elapsed().as_micros() as u64);
            metrics.as_object_mut().unwrap().remove("bytes");
            metrics
        }
        Command::Waveform {
            port,
            fields,
            format,
            big_endian,
            protocol,
            duration,
        } => {
            use instrument::Input;
            let input = if let Some(path) = protocol {
                Input::Protocol {
                    protocol: parse(&path)?,
                }
            } else {
                match format.as_str() {
                    "text" => Input::Text { names: fields },
                    "just-float" => Input::JustFloat { names: fields },
                    _ => Input::Raw {
                        kind: format,
                        little: !big_endian,
                        names: fields,
                    },
                }
            };
            let t = target(root, &port, false)?;
            let mut scope =
                instrument::Wave::new(input, &t.prefs.params.encoding).map_err(invalid)?;
            signals()?;
            let mut link = connect(&t)?;
            let start = Instant::now();
            let mut buf = [0; 4096];
            let mut index = 0u64;
            while !stopped() && duration.is_none_or(|d| start.elapsed() < d) {
                let n = match link.read(&mut buf) {
                    Ok(0) => break,
                    Ok(n) => n,
                    Err(e)
                        if matches!(
                            e.kind(),
                            std::io::ErrorKind::WouldBlock
                                | std::io::ErrorKind::TimedOut
                                | std::io::ErrorKind::Interrupted
                        ) =>
                    {
                        continue
                    }
                    Err(e) => return Err(e.into()),
                };
                let batch = scope.push(&buf[..n]).map_err(invalid)?;
                let ms = start.elapsed().as_millis();
                for values in batch["samples"].as_array().unwrap() {
                    let point = json!({"index":index,"atMs":ms,"values":values});
                    output(json, point.clone(), point)?;
                    index += 1;
                }
            }
            return Ok(if stopped() { 130 } else { 0 });
        }
        Command::Bridge {
            port,
            peer,
            peer_baud,
            duration,
        } => {
            let a = target(root.clone(), &port, false)?;
            let b = target(
                root,
                &PortArgs {
                    target: peer,
                    baud: peer_baud,
                    ..Default::default()
                },
                false,
            )?;
            if a.port.path == b.port.path {
                return Err(invalid("桥接目标不能相同"));
            }
            signals()?;
            transfer::bridge(&mut connect(&a)?, &mut connect(&b)?, &STOP, duration)
                .map_err(anyhow::Error::msg)?
        }
        Command::Respond {
            port,
            file,
            duration,
            dry_run,
        } => {
            let t = target(root, &port, dry_run)?;
            let mut rules = Responder::new(parse(&file)?, &t.prefs.params).map_err(invalid)?;
            if dry_run {
                json!({"valid":true})
            } else {
                signals()?;
                rules
                    .run(&mut connect(&t)?, &STOP, duration)
                    .map_err(anyhow::Error::msg)?
            }
        }
        Command::Suite {
            port,
            file,
            sn,
            firmware,
            dry_run,
        } => {
            let suite: Suite = parse(&file)?;
            let t = target(root.clone(), &port, dry_run)?;
            suite
                .check(&t.prefs.params, &sn, &firmware)
                .map_err(invalid)?;
            if dry_run {
                json!({"valid":true})
            } else {
                signals()?;
                let report = suite
                    .run(&mut connect(&t)?, &t.prefs.params, &sn, &firmware, &STOP)
                    .map_err(anyhow::Error::msg)?;
                automation::save_report(&paths(root)?.0, &report).map_err(anyhow::Error::msg)?;
                if report["status"] == "FAIL" {
                    code = 7
                }
                report
            }
        }
        Command::Report { .. } => {
            json!(automation::history(&paths(root)?.0).map_err(anyhow::Error::msg)?)
        }
        Command::Xmodem { port, file } | Command::Ymodem { port, file } => {
            let data = bytes(&file)?;
            let name = file
                .file_name()
                .and_then(|s| s.to_str())
                .ok_or_else(|| invalid("无效文件名"))?;
            // 串口打开时可能改变控制线状态。文件预检失败时连目标都不解析。
            transfer::validate_modem_file(name, data.len()).map_err(invalid)?;
            let t = target(root, &port, false)?;
            if t.port.path.starts_with("udp://") {
                return Err(invalid("文件握手需要串口或 TCP"));
            }
            signals()?;
            transfer::modem(&mut connect(&t)?, name, &data, y, &STOP).map_err(anyhow::Error::msg)?
        }
    };
    if stopped() {
        code = 130
    }
    if events::enabled() && code != 0 {
        events::emit(
            "result",
            value,
            code,
            if code == 7 {
                "套件未通过"
            } else {
                "已取消"
            },
        )?;
    } else {
        output(json, value.clone(), serde_json::to_string_pretty(&value)?)?
    }
    Ok(code)
}
