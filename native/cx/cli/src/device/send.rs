//! 单次发送：复用远端会话、网络目标或本地串口解析结果。
use super::target::Target;
use crate::{
    args::Send,
    invalid,
    request::{Frame, Plan},
};
use anyhow::Result;
use scx_core::wire;
use std::{
    io::{self, Read},
    path::PathBuf,
    time::Duration,
};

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
        requested: args.session.as_deref().unwrap_or(&args.port.target),
        steps: vec![step],
        count: args.count.get(),
        group: false,
        raw: args.raw,
        json,
        dry: args.dry_run,
        request: args.request,
    };
    // 复用会话的预演只取设置，不得申请写租约或进入 connected 实发分支。
    if plan.dry {
        return plan.execute(target);
    }
    if let Some((_, mut link)) = remote {
        link.acquire()?;
        return plan.connected(target, &mut link);
    }
    plan.execute(target)
}
