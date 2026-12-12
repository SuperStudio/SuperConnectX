//! 命令行宿主。真实端口由系统枚举，回放和预演不调用枚举，显式 PTY 测试也不扫描设备。
use crate::{
    args::{PortArgs, Send},
    invalid, output, problem, signals, stopped, STOP,
};
use anyhow::{ensure, Result};
use base64::{engine::general_purpose::STANDARD, Engine};
use scx_core::{
    commands::Book,
    ports::{self, Port, Scan},
    preferences::{self, SerialPreferences},
    serial::{driver::Device, Codec},
    session, storage, wire,
};
use serde_json::{json, Value};
use std::{
    fs::File,
    io::{self, BufRead, Read, Write},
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
    dir: PathBuf,
    port: Port,
    prefs: SerialPreferences,
}
impl Target {
    pub fn resolve(root: Option<PathBuf>, args: &PortArgs, offline: bool) -> Result<Self> {
        let (dir, legacy) = paths(root)?;
        let target = &args.target;
        let id = target.to_ascii_uppercase();
        let number = id.strip_prefix("COM").unwrap_or(&id);
        let numeric = !number.is_empty() && number.bytes().all(|b| b.is_ascii_digit());
        if target.trim().is_empty() {
            return Err(invalid("目标不能为空"));
        }
        let profile = if numeric || target.starts_with('/') {
            None
        } else {
            preferences::profile(&dir, target).map_err(missing)?
        };
        let raw = profile
            .as_ref()
            .and_then(|p| p["name"].as_str())
            .unwrap_or(target);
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
        Ok(Self { dir, port, prefs })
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
                    || ["denied", "busy", "permission", "access is"]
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
    fn marker(&self, until: Option<&str>) -> Result<Option<Vec<u8>>> {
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
    fn reply(&self, json: bool, raw: bool, length: usize, reply: session::Reply) -> Result<u8> {
        if json {
            println!(
                "{}",
                json!({"target":self.port.path,"sent":length,"received":reply.data.len(),"base64":STANDARD.encode(&reply.data),"reason":reply.reason})
            )
        } else {
            let mut out = io::stdout().lock();
            if raw {
                out.write_all(&reply.data)?
            } else {
                let mut codec = Codec::new(&self.prefs.params).map_err(invalid)?;
                codec.set_hex(false);
                out.write_all(codec.display(&reply.data))?;
            }
            out.flush()?;
        }
        if reply.status != 0 {
            eprintln!("cx: {}", reply.reason)
        }
        Ok(reply.status)
    }
}
fn delay(d: Duration) {
    let start = Instant::now();
    while !stopped() && start.elapsed() < d {
        std::thread::sleep(
            d.saturating_sub(start.elapsed())
                .min(Duration::from_millis(25)),
        )
    }
}
pub fn send(root: Option<PathBuf>, args: Send, json: bool) -> Result<u8> {
    let target = Target::resolve(root, &args.port, args.dry_run)?;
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
    let marker = target.marker(args.until.as_deref())?;
    if args.dry_run {
        let hex = wire::hex(&bytes);
        output(
            json,
            json!({"hex":hex,"bytes":bytes.len(),"count":args.count.get()}),
            &hex,
        )?;
        return Ok(0);
    }
    signals()?;
    let mut device = target.open()?;
    for n in 0..args.count.get() {
        if n > 0 {
            delay(args.every.unwrap_or(Duration::from_millis(100)))
        }
        let reply = session::exchange(
            &mut device,
            &bytes,
            marker.as_deref(),
            args.timeout,
            args.no_wait,
            &STOP,
        )?;
        let code = target.reply(json, args.raw, bytes.len(), reply)?;
        if code != 0 {
            return Ok(code);
        }
    }
    Ok(0)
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
pub fn commands(root: Option<PathBuf>, json: bool) -> Result<()> {
    let b = book(&paths(root)?.0)?;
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
        println!("{}", json!(groups))
    } else {
        for g in groups {
            println!("{}\t{}", g["name"], g["commands"])
        }
    }
    Ok(())
}
pub struct Repeat {
    pub count: u64,
    pub dry_run: bool,
    pub until: Option<String>,
    pub timeout: Duration,
    pub json: bool,
}
pub fn group(root: Option<PathBuf>, args: PortArgs, name: String, opts: Repeat) -> Result<u8> {
    let target = Target::resolve(root, &args, opts.dry_run)?;
    let b = book(&target.dir)?;
    // 在打开设备前校验整组，防止中途才发现下一帧无法编码。
    let steps = b
        .serial_group(&name)
        .map_err(missing)?
        .into_iter()
        .map(|p| {
            wire::frame(
                &target.prefs.params,
                &p.command,
                false,
                target.prefs.ending(),
                None,
            )
            .map(|v| (v, p.delay.max(100)))
            .map_err(invalid)
        })
        .collect::<Result<Vec<_>>>()?;
    if opts.dry_run {
        for (frame, delay) in steps {
            output(
                opts.json,
                json!({"hex":wire::hex(&frame),"delay":delay}),
                wire::hex(&frame),
            )?
        }
        return Ok(0);
    }
    let marker = target.marker(opts.until.as_deref())?;
    signals()?;
    let mut device = target.open()?;
    let mut wait = Duration::ZERO;
    for _ in 0..opts.count {
        for (i, (bytes, ms)) in steps.iter().enumerate() {
            delay(wait);
            let r = session::exchange(
                &mut device,
                bytes,
                marker.as_deref(),
                opts.timeout,
                marker.is_none(),
                &STOP,
            )?;
            let status = target.reply(opts.json, false, bytes.len(), r)?;
            if status != 0 {
                eprintln!("命令组在第 {} 项停止", i + 1);
                return Ok(status);
            }
            wait = Duration::from_millis((*ms).into());
        }
    }
    Ok(0)
}

pub fn interactive(root: Option<PathBuf>, args: PortArgs, json: bool) -> Result<()> {
    let mut target = Target::resolve(root, &args, false)?;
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
    std::thread::spawn(move || {
        for line in io::stdin().lock().lines() {
            if tx.send(line).is_err() {
                break;
            }
        }
    });
    let mut buf = [0; 4096];
    while !stopped() {
        match rx.try_recv() {
            Ok(line) => {
                let line = line?;
                // 本地命令优先解析，双斜线转义为实际发送内容。
                match line.as_str() {
                    "/exit" | "/quit" => break,
                    "/help" => {
                        eprintln!("/exit  /hex 01 03  /view hex|text");
                        eprintln!("/set eol crlf|cr|lf|none  /save  //发送斜杠");
                    }
                    "/view hex" => codec.set_hex(true),
                    "/view text" => codec.set_hex(false),
                    "/save" => {
                        let row = (target.port.path.clone(), target.prefs.clone());
                        preferences::merge(&target.dir, [row].into(), false)
                            .map_err(anyhow::Error::msg)?;
                        eprintln!("已保存串口偏好")
                    }
                    s if s.starts_with("/set eol ") => {
                        let e = &s[9..];
                        wire::ending(e).map_err(invalid)?;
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
                        let data = wire::frame(&target.prefs.params, text, hex, eol, None)
                            .map_err(invalid)?;
                        let mut pos = 0;
                        while pos < data.len() && !stopped() {
                            let n = port.send(&data[pos..])?;
                            ensure!(n > 0, "写入中断");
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
                if json {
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
    Ok(())
}
