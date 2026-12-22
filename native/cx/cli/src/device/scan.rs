//! 枚举在线串口与离线样本，保持回放路径不访问真实设备。
use super::paths::paths;
use crate::{invalid, output};
use anyhow::{ensure, Result};
use scx_core::ports::{self, Port, Scan};
use scx_core::storage;
use std::{
    fs::File,
    io,
    path::{Path, PathBuf},
};

pub(super) fn system() -> Result<Vec<Port>> {
    ports::system_ports().map_err(anyhow::Error::msg)
}
pub(super) fn scan(ports: Vec<Port>, dir: &Path, old: &Path, live: bool) -> Scan {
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
            super::interactive::interactive(
                root,
                crate::args::PortArgs {
                    target: target.trim().into(),
                    ..Default::default()
                },
                false,
            )?
        }
    }
    Ok(())
}
