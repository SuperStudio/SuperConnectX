//! 交互式串口会话：本地命令、录制、偏好保存与断线重连。
use super::target::Target;
use crate::{args::PortArgs, invalid, signals, stopped};
use anyhow::{ensure, Result};
use base64::{engine::general_purpose::STANDARD, Engine};
use scx_core::{preferences, serial::Codec, wire};
use serde_json::json;
use std::{
    fs::File,
    io::{self, Read, Write},
    path::PathBuf,
    time::Duration,
};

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
                        if let Err(e) =
                            super::commands::commands(Some(target.dir.clone()), json, "ls", None)
                        {
                            eprintln!("{e}")
                        }
                    }
                    "/reconnect" => {
                        // 重连前重新解析并核对设备身份，防止路径复用后连到另一台设备。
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
                        let steps = match super::commands::preset_frames(&target, &s[5..], None) {
                            Ok(v) => v,
                            Err(e) => {
                                eprintln!("{e}");
                                continue;
                            }
                        };
                        let mut wait = Duration::ZERO;
                        for step in steps {
                            super::timing::delay(wait);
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
