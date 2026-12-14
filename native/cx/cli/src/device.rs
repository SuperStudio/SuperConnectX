//! 命令行宿主。真实端口由系统枚举，回放和预演不调用枚举，显式 PTY 测试也不扫描设备。
use crate::{
    args::{PortArgs, Request, Send},
    invalid, output, problem,
    request::{Frame, Plan},
    signals, stopped,
};
use anyhow::{ensure, Result};
use base64::{engine::general_purpose::STANDARD, Engine};
use scx_core::{
    commands::Book,
    ports::{self, Port, Scan},
    preferences::{self, SerialPreferences},
    serial::{driver::Device, Codec},
    storage, wire,
};
use serde_json::{json, Value};
use std::{
    fs::File,
    io::{self, Read, Write},
    path::{Path, PathBuf},
    time::{Duration, Instant},
};

pub fn paths(root: Option<PathBuf>) -> Result<(PathBuf, PathBuf)> {
    if let Some(dir) = root {
        return Ok((dir.clone(), dir.join("userdata")));
    }
    let base =
        dirs::config_dir().ok_or_else(|| invalid("无法确定配置目录，请提供 --config-dir"))?;
    Ok((
        base.join("superconnectx.superstudio"),
        base.join("superconnectx/userdata"),
    ))
}
fn missing(s: impl ToString) -> anyhow::Error {
    problem(3, s)
}
fn system() -> Result<Vec<Port>> {
    ports::system_ports().map_err(anyhow::Error::msg)
}
fn scan(ports: Vec<Port>, dir: &Path, old: &Path, live: bool) -> Scan {
    Scan::collect(ports, Some((dir, old)), live, &mut Default::default())
}
pub fn list(
    root: Option<PathBuf>,
    fixture: Option<PathBuf>,
    long: bool,
    json: bool,
    choose: bool,
) -> Result<()> {
    let (dir, old) = paths(root.clone())?;
    let live = fixture.is_none();
    let items = if let Some(file) = fixture {
        ensure!(root.is_some() && !choose, "离线样本必须指定 --config-dir");
        let paths: Vec<String> =
            serde_json::from_slice(&storage::bounded(File::open(file)?).map_err(invalid)?)?;
        paths
            .into_iter()
            .map(|path| Port {
                path,
                ..Default::default()
            })
            .collect()
    } else {
        system()?
    };
    let scan = scan(items, &dir, &old, live);
    if json {
        return output(true, serde_json::to_value(scan)?, "");
    }
    for p in &scan.devices {
        let name = p.display_name.as_ref().unwrap_or(&p.path);
        println!(
            "{name}\t{}\t{}",
            p.friendly_name.as_deref().unwrap_or(""),
            if long {
                format!(
                    "{}  {}  {}:{}  {}",
                    p.path,
                    p.kind.unwrap_or("unknown"),
                    p.vendor_id.as_deref().unwrap_or("-"),
                    p.product_id.as_deref().unwrap_or("-"),
                    p.serial_number.as_deref().unwrap_or("-")
                )
            } else {
                p.path.clone()
            }
        )
    }
    if scan.devices.is_empty() {
        eprintln!("没有在线串口");
        return Ok(());
    }
    if choose {
        eprint!("输入 COM 编号或路径，回车退出 > ");
        let mut target = String::new();
        io::stdin().read_line(&mut target)?;
        if !target.trim().is_empty() {
            interactive(
                root,
                PortArgs {
                    target: target.trim().into(),
                    ..Default::default()
                },
                false,
            )?
        }
    }
    Ok(())
}

pub struct Target {
    pub dir: PathBuf,
    pub port: Port,
    pub prefs: SerialPreferences,
    pub source: &'static str,
}
impl Target {
    pub fn resolve(root: Option<PathBuf>, args: &PortArgs, offline: bool) -> Result<Self> {
        let (dir, legacy) = paths(root)?;
        let target = &args.target;
        let id = target.to_ascii_uppercase();
        let number = id.strip_prefix("COM").unwrap_or(&id);
        let numeric = !number.is_empty() && number.bytes().all(|b| b.is_ascii_digit());
        if target == "-" || target.trim().is_empty() {
            return Err(invalid("目标不能为空或 -，标准输入目标仅限 rec"));
        }
        let profile = if numeric || target.starts_with('/') {
            None
        } else {
            preferences::profile(&dir, target).map_err(missing)?
        };
        if profile
            .as_ref()
            .is_some_and(|v| v["name"].as_str().is_none_or(|s| s.trim().is_empty()))
        {
            return Err(missing("串口连接缺少有效路径"));
        }
        let raw = profile
            .as_ref()
            .and_then(|p| p["name"].as_str())
            .unwrap_or(target);
        let mut source = if profile.is_some() {
            "profile"
        } else if numeric {
            "number"
        } else if target.starts_with("/dev/") {
            "path"
        } else {
            "unresolved"
        };
        let path = if offline && numeric {
            let n = number.parse::<usize>().map_err(invalid)?;
            if n == 0 {
                return Err(invalid("COM 编号从 1 开始"));
            }
            let saved = if cfg!(windows) {
                None
            } else {
                ports::cached_path(&dir, n).map_err(invalid)?
            };
            if saved.is_some() {
                source = "cache";
            }
            saved.unwrap_or_else(|| format!("COM{n}"))
        } else {
            raw.into()
        };
        let port = if offline || ports::pty(&path) {
            Port {
                path,
                ..Default::default()
            }
        } else {
            let all = scan(system()?, &dir, &legacy, true);
            #[cfg(target_os = "linux")]
            let path = if path.starts_with("/dev/serial/by-id/") {
                std::fs::canonicalize(path)?.to_string_lossy().into_owned()
            } else {
                path
            };
            all.resolve(&path).map_err(missing)?.clone()
        };
        let rows = preferences::load(&dir).map_err(anyhow::Error::msg)?;
        let mut prefs = rows
            .get(&port.path)
            .or_else(|| {
                port.path
                    .strip_prefix("/dev/cu.")
                    .and_then(|s| rows.get(&format!("/dev/tty.{s}")))
            })
            .cloned()
            .unwrap_or_default();
        if let Some(profile) = profile {
            let mut merged = serde_json::to_value(prefs)?;
            for (key, value) in profile.as_object().ok_or_else(|| missing("串口配置损坏"))? {
                merged[key] = value.clone()
            }
            prefs = serde_json::from_value(merged).map_err(invalid)?;
        }
        if let Some(baud) = args.baud {
            prefs.baud = baud
        }
        if let Some(e) = &args.eol {
            prefs.auto_newline = e != "none";
            if prefs.auto_newline {
                prefs.line_ending = e.to_ascii_uppercase()
            }
        }
        let p = &mut prefs.params;
        if let Some(s) = &args.encoding {
            p.encoding = s.to_ascii_lowercase()
        }
        if let Some(n) = args.data_bits {
            p.data_bits = n
        }
        if let Some(n) = args.stop_bits {
            p.stop_bits = n
        }
        if let Some(s) = &args.parity {
            p.parity = s.clone()
        }
        if let Some(s) = &args.flow {
            p.flow_control = s.clone()
        }
        if let Some(n) = args.open_timeout {
            p.read_timeout = n
        }
        if let Some(n) = args.write_timeout {
            p.write_timeout = n
        }
        p.dtr = args.dtr.or(p.dtr);
        p.rts = args.rts.or(p.rts);
        if !prefs.valid() || args.rts.is_some() && prefs.params.flow_control == "hardware" {
            return Err(invalid("串口参数无效，硬件流控时不能手动控制 RTS"));
        }
        Ok(Self {
            dir,
            port,
            prefs,
            source,
        })
    }
    pub fn open(&self) -> Result<Device> {
        let path = &self.port.path;
        self.prefs
            .params
            .clone()
            .open(&self.port, self.prefs.baud, &self.dir, || {
                if ports::pty(path) {
                    Ok(vec![self.port.clone()])
                } else {
                    ports::system_ports()
                }
            })
            .map_err(|e| {
                let lower = e.to_ascii_lowercase();
                let code = if e.contains("占用")
                    || [
                        "denied",
                        "busy",
                        "permission",
                        "access is",
                        "exclusive lock",
                    ]
                    .iter()
                    .any(|w| lower.contains(w))
                {
                    4
                } else if e.contains("离线") {
                    3
                } else {
                    1
                };
                problem(code, format!("无法打开 {path}，{e}"))
            })
    }
    pub fn info(&self, json: bool) -> Result<()> {
        output(
            json,
            json!({"device":self.port,"settings":self.prefs}),
            format!(
                "{}\t{}\n{}",
                self.port.display_name.as_deref().unwrap_or(""),
                self.port.path,
                serde_json::to_string_pretty(&self.prefs)?
            ),
        )
    }
    pub fn marker(&self, until: Option<&str>) -> Result<Option<Vec<u8>>> {
        let codec = Codec::new(&self.prefs.params).map_err(invalid)?;
        until
            .map(|s| {
                let v = codec.encode(s).map_err(invalid)?;
                if !(1..=1024).contains(&v.len()) {
                    return Err(invalid("应答结束标志必须为 1 至 1024 字节"));
                }
                Ok(v)
            })
            .transpose()
    }
}
pub fn delay(d: Duration) {
    let start = Instant::now();
    while !stopped() && start.elapsed() < d {
        std::thread::sleep(
            d.saturating_sub(start.elapsed())
                .min(Duration::from_millis(25)),
        )
    }
}
pub fn send(root: Option<PathBuf>, args: Send, json: bool) -> Result<u8> {
    let remote = args
        .session
        .as_deref()
        .map(|id| crate::background::connect(root.clone(), id))
        .transpose()?;
    let target = if let Some((target, _)) = remote.as_ref() {
        let mut prefs = target.prefs.clone();
        if let Some(e) = &args.port.eol {
            prefs.auto_newline = e != "none";
            if prefs.auto_newline {
                prefs.line_ending = e.to_ascii_uppercase();
            }
        }
        Target {
            dir: target.dir.clone(),
            prefs,
            port: target.port.clone(),
            source: "session",
        }
    } else if args.port.target.contains("://") {
        crate::network::target(&args.port)?
    } else {
        Target::resolve(root, &args.port, args.dry_run)?
    };
    let bytes = if args.raw {
        let mut v = Vec::new();
        io::stdin()
            .take((wire::MAX_PACKET + 1) as u64)
            .read_to_end(&mut v)?;
        if !(1..=wire::MAX_PACKET).contains(&v.len()) {
            return Err(invalid("原始输入必须为 1 至 16384 字节"));
        }
        v
    } else {
        let eol = if args.hex && args.port.eol.is_none() {
            "none"
        } else {
            target.prefs.ending()
        };
        wire::frame(
            &target.prefs.params,
            args.text.as_deref().unwrap_or(""),
            args.hex,
            eol,
            args.crc.as_deref(),
        )
        .map_err(invalid)?
    };
    let eol = if args.raw || args.hex && args.port.eol.is_none() {
        "none"
    } else {
        target.prefs.ending()
    };
    let step = Frame::new(
        bytes,
        args.every.unwrap_or(Duration::from_millis(100)),
        if args.raw {
            "raw"
        } else if args.hex {
            "hex"
        } else {
            "text"
        },
        eol,
        args.crc.as_deref(),
        args.request.crc_order.as_deref(),
        false,
    )?;
    let plan = Plan {
        requested: &args.port.target,
        steps: vec![step],
        count: args.count.get(),
        group: false,
        raw: args.raw,
        json,
        dry: args.dry_run,
        request: args.request,
    };
    if let Some((_, mut link)) = remote {
        link.acquire()?;
        return plan.connected(target, &mut link);
    }
    plan.execute(target)
}
fn book(dir: &Path) -> Result<Book> {
    let path = dir.join("commands.json");
    if !path.try_exists()? {
        return Ok(Book::default());
    }
    let b: Book = serde_json::from_slice(&storage::bounded(File::open(path)?).map_err(invalid)?)?;
    b.validate().map_err(invalid)?;
    Ok(b)
}
pub fn commands(
    root: Option<PathBuf>,
    json: bool,
    action: &str,
    name: Option<String>,
) -> Result<()> {
    let b = book(&paths(root)?.0)?;
    if (action == "show") != name.is_some() {
        return Err(invalid("用法 cx cmd ls 或 cx cmd show <组名>"));
    }
    if let Some(name) = name {
        let rows:Vec<_>=b.serial_group(&name).map_err(missing)?.iter().enumerate()
            .map(|(i,p)|json!({
                "step":i+1,"name":p.name,"delay":p.delay.max(100),
                "hexMode":p.hex_mode.unwrap_or(false),"appendNewline":p.append_newline,"appendCrc":p.append_crc
            })).collect();
        return output(json, json!(rows), serde_json::to_string_pretty(&rows)?);
    }
    let groups: Vec<Value> = b
        .groups
        .iter()
        .filter(|g| g.connection_type == "com")
        .map(|g| {
            let names = b
                .serial_group(&g.name)
                .unwrap_or_default()
                .iter()
                .map(|c| c.name.clone())
                .collect::<Vec<_>>();
            json!({"name":g.name,"commands":names})
        })
        .collect();
    if json {
        output(true, json!(groups), "")?
    } else {
        for g in groups {
            println!("{}\t{}", g["name"], g["commands"])
        }
    }
    Ok(())
}
pub fn group(
    root: Option<PathBuf>,
    args: PortArgs,
    name: String,
    count: u64,
    dry: bool,
    request: Request,
    json: bool,
) -> Result<u8> {
    let target = Target::resolve(root, &args, dry)?;
    let steps = preset_frames(&target, &name, request.crc_order.as_deref())?;
    Plan {
        requested: &args.target,
        steps,
        count,
        group: true,
        raw: false,
        json,
        dry,
        request,
    }
    .execute(target)
}
fn preset_frames(target: &Target, name: &str, order: Option<&str>) -> Result<Vec<Frame>> {
    let b = book(&target.dir)?;
    // 在打开设备前校验整组，防止中途才发现下一帧无法编码。
    let steps = b
        .serial_group(name)
        .map_err(missing)?
        .into_iter()
        .map(|p| {
            let binary = p.hex_mode.unwrap_or(false);
            let newline = p
                .append_newline
                .unwrap_or(!binary && target.prefs.auto_newline);
            let eol = if newline {
                &target.prefs.line_ending
            } else {
                "none"
            };
            let crc = (binary && p.append_crc == Some(true)).then_some({
                match target.prefs.crc_method.as_deref() {
                    Some("BCC(异或校验)") => "bcc",
                    Some("LRC(纵向冗余校验)" | "累加和校验( 0x100 - Sum 的差值)") => {
                        "lrc"
                    }
                    Some("累加和校验") => "sum8",
                    None | Some("crc16modbus") => "CRC-16/MODBUS",
                    Some(method) => method,
                }
            });
            let bytes =
                wire::frame(&target.prefs.params, &p.command, binary, eol, crc).map_err(invalid)?;
            Frame::new(
                bytes,
                Duration::from_millis(p.delay.max(100).into()),
                if binary { "hex" } else { "text" },
                eol,
                crc,
                order,
                true,
            )
        })
        .collect::<Result<Vec<_>>>()?;
    Ok(steps)
}

pub fn interactive(root: Option<PathBuf>, args: PortArgs, json: bool) -> Result<()> {
    let mut target = Target::resolve(root.clone(), &args, false)?;
    signals()?;
    let mut port = target.open()?;
    eprintln!(
        "{} · {} · {} · {}，/help 显示帮助",
        target.port.path,
        target.prefs.baud,
        target.prefs.params.encoding,
        target.prefs.ending()
    );
    let mut codec = Codec::new(&target.prefs.params).map_err(invalid)?;
    let (tx, rx) = std::sync::mpsc::sync_channel(16);
    #[cfg(unix)]
    let guard = crate::editor::enable();
    #[cfg(unix)]
    let edit = guard.is_some();
    #[cfg(not(unix))]
    let edit = false;
    std::thread::spawn(move || crate::editor::input(tx, edit));
    let mut sent = 0usize;
    let mut received = 0usize;
    let mut recording: Option<(PathBuf, File, u64)> = None;
    let mut history = std::collections::VecDeque::new();
    let mut buf = [0; 4096];
    while !stopped() {
        match rx.try_recv() {
            Ok(line) => {
                let line = line?;
                // 本地命令优先解析，双斜线转义为实际发送内容。
                if crate::editor::remember(&line) {
                    if history.len() == 100 {
                        history.pop_front();
                    }
                    history.push_back(line.clone());
                }
                match line.as_str() {
                    "/status" | "/stats" => eprintln!(
                        "{} {} baud {} {} TX={sent} RX={received}",
                        target.port.path,
                        target.prefs.baud,
                        target.prefs.params.encoding,
                        target.prefs.ending()
                    ),
                    "/history" => {
                        eprintln!("{}", history.iter().cloned().collect::<Vec<_>>().join("\n"))
                    }
                    "/clear" => history.clear(),
                    "/cmd" => {
                        if let Err(e) = commands(Some(target.dir.clone()), json, "ls", None) {
                            eprintln!("{e}")
                        }
                    }
                    "/reconnect" => {
                        let next = Target::resolve(root.clone(), &args, false);
                        if !next.is_ok_and(|v| {
                            v.port.path == target.port.path
                                && v.port.serial_number == target.port.serial_number
                                && v.port.vendor_id == target.port.vendor_id
                                && v.port.product_id == target.port.product_id
                        }) {
                            eprintln!("设备身份变化，拒绝重连");
                            continue;
                        }
                        drop(port);
                        port = target.open()?;
                        codec = Codec::new(&target.prefs.params).map_err(invalid)?;
                        eprintln!("已重连");
                    }
                    s if s.starts_with("/set baud ") => {
                        let Ok(n) = s[10..].parse::<u32>() else {
                            eprintln!("无效波特率");
                            continue;
                        };
                        match port.apply(scx_core::serial::Update::Baud(n)) {
                            Ok(()) => target.prefs.baud = n,
                            Err(e) => eprintln!("{e}"),
                        }
                    }
                    s if s.starts_with("/rec start ") => {
                        if recording.is_some() {
                            eprintln!("正在录制");
                            continue;
                        }
                        let path = PathBuf::from(&s[11..]);
                        match File::create_new(&path) {
                            Ok(f) => recording = Some((path, f, 0)),
                            Err(e) => eprintln!("录制失败 {e}"),
                        }
                    }
                    "/rec stop" => {
                        if let Some((path, _, bytes)) = recording.take() {
                            eprintln!("{} {bytes} bytes", path.display())
                        }
                    }
                    s if s.starts_with("/run ") => {
                        let steps = match preset_frames(&target, &s[5..], None) {
                            Ok(v) => v,
                            Err(e) => {
                                eprintln!("{e}");
                                continue;
                            }
                        };
                        let mut wait = Duration::ZERO;
                        for step in steps {
                            delay(wait);
                            let mut pos = 0;
                            while pos < step.bytes.len() && !stopped() {
                                let n = port.send(&step.bytes[pos..])?;
                                ensure!(n > 0, "写入中断");
                                pos += n;
                                sent += n;
                            }
                            wait = step.delay;
                        }
                    }
                    "/exit" | "/quit" => break,
                    "/help" => {
                        eprintln!("/exit  /hex 01 03  /view hex|text  /status  /history  /clear  /cmd  /run <组名>");
                        eprintln!(
                            "/stats  /set baud <速率>  /reconnect  /rec start <新路径>  /rec stop"
                        );
                        eprintln!("/set eol crlf|cr|lf|none  /save  //发送斜杠");
                    }
                    "/view hex" => codec.set_hex(true),
                    "/view text" => codec.set_hex(false),
                    "/save" => {
                        let row = (target.port.path.clone(), target.prefs.clone());
                        if let Err(e) = preferences::merge(&target.dir, [row].into(), false) {
                            eprintln!("保存失败 {e}");
                            continue;
                        }
                        eprintln!("已保存串口偏好")
                    }
                    s if s.starts_with("/set eol ") => {
                        let e = &s[9..];
                        if let Err(e) = wire::ending(e) {
                            eprintln!("{e}");
                            continue;
                        }
                        target.prefs.auto_newline = !e.eq_ignore_ascii_case("none");
                        if target.prefs.auto_newline {
                            target.prefs.line_ending = e.to_ascii_uppercase()
                        }
                    }
                    "" => {}
                    s if s.starts_with('/') && !s.starts_with("//") && !s.starts_with("/hex ") => {
                        eprintln!("未知本地命令，输入 /help")
                    }
                    s => {
                        let (text, hex, eol) = if let Some(h) = s.strip_prefix("/hex ") {
                            (h, true, "none")
                        } else {
                            (
                                s.strip_prefix('/').unwrap_or(s),
                                false,
                                target.prefs.ending(),
                            )
                        };
                        let data = match wire::frame(&target.prefs.params, text, hex, eol, None) {
                            Ok(v) => v,
                            Err(e) => {
                                eprintln!("{e}");
                                continue;
                            }
                        };
                        let mut pos = 0;
                        while pos < data.len() && !stopped() {
                            let n = port.send(&data[pos..])?;
                            ensure!(n > 0, "写入中断");
                            sent += n;
                            pos += n
                        }
                    }
                }
            }
            Err(std::sync::mpsc::TryRecvError::Disconnected) => break,
            Err(std::sync::mpsc::TryRecvError::Empty) => {}
        }
        match port.read(&mut buf) {
            Ok(0) => anyhow::bail!("设备已断开"),
            Ok(n) => {
                received += n;
                if let Some((path, file, bytes)) = &mut recording {
                    if let Err(e) = file.write_all(&buf[..n]) {
                        eprintln!("录制中止 {} 已确认 {bytes} 字节 {e}", path.display());
                        recording = None;
                    } else {
                        *bytes += n as u64;
                    }
                }
                if crate::events::enabled() {
                    crate::events::emit(
                        "item",
                        json!({"base64":STANDARD.encode(&buf[..n])}),
                        0,
                        "",
                    )?;
                } else if json {
                    println!("{}", json!({"base64":STANDARD.encode(&buf[..n])}))
                } else {
                    let mut out = io::stdout().lock();
                    out.write_all(codec.display(&buf[..n]))?;
                    out.flush()?
                }
            }
            Err(e)
                if matches!(
                    e.kind(),
                    io::ErrorKind::TimedOut
                        | io::ErrorKind::Interrupted
                        | io::ErrorKind::WouldBlock
                ) => {}
            Err(e) => return Err(e.into()),
        }
    }
    if crate::events::enabled() {
        crate::events::emit("summary", json!({"sent":sent,"received":received}), 0, "")?;
    }
    Ok(())
}
