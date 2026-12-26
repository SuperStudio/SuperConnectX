//! JSON 脚本和分包文件在打开端口前生成整轮帧，执行和预演使用同一个 Plan。
use crate::{
    args::{PortArgs, Request},
    device::Target,
    invalid, network,
    request::{Frame, Plan},
};
use anyhow::Result;
use scx_core::lab;
use std::{fs::File, io::Read, path::PathBuf, time::Duration};

pub fn target(root: Option<PathBuf>, port: &PortArgs, dry: bool) -> Result<Target> {
    if port.target.contains("://") {
        network::target(port)
    } else {
        Target::resolve(root, port, dry)
    }
}
pub fn run(
    root: Option<PathBuf>,
    port: PortArgs,
    file: PathBuf,
    variables: Vec<String>,
    count: u64,
    dry: bool,
    json: bool,
) -> Result<u8> {
    execute(
        root,
        port,
        file,
        variables,
        Run {
            count,
            dry,
            json,
            mode: crate::bench::Mode::Normal,
        },
    )
}
pub struct Run {
    pub count: u64,
    pub dry: bool,
    pub json: bool,
    pub mode: crate::bench::Mode,
}
pub fn execute(
    root: Option<PathBuf>,
    port: PortArgs,
    file: PathBuf,
    variables: Vec<String>,
    run: Run,
) -> Result<u8> {
    let Run {
        count,
        dry,
        json,
        mode,
    } = run;
    // 抓包转脚本后每个原始字节展开为两个十六进制字符和一个空格。
    let mut bytes = Vec::new();
    File::open(file)?
        .take(16 * 1024 * 1024 + 1)
        .read_to_end(&mut bytes)?;
    if bytes.len() > 16 * 1024 * 1024 {
        return Err(invalid("脚本超过 16 MiB"));
    }
    let rows = serde_json::from_slice(&bytes)
        .map_err(|e| invalid(format!("脚本格式错误，第 {} 行", e.line())))?;
    let target = target(root, &port, dry)?;
    let mut steps = Vec::new();
    for frame in lab::prepare(
        rows,
        &variables,
        &target.prefs.params,
        target.prefs.ending(),
    )
    .map_err(invalid)?
    {
        let row = frame.step;
        let mut step = Frame::new(
            frame.bytes,
            Duration::from_millis(row.delay_ms),
            if row.hex { "hex" } else { "text" },
            &frame.eol,
            row.crc.as_deref(),
            None,
            false,
        )?;
        step.condition = Some(Request {
            expect: row.expect,
            expect_regex: row.expect_regex,
            fail_on: row.fail_on,
            timeout: Duration::from_millis(frame.timeout_ms),
            ..Default::default()
        });
        steps.push(step);
    }
    Plan {
        requested: &port.target,
        steps,
        count,
        group: true,
        raw: false,
        json,
        dry,
        request: Request::default(),
    }
    .execute_with(target, mode)
}
pub fn send_file(
    root: Option<PathBuf>,
    port: PortArgs,
    file: PathBuf,
    chunk: u16,
    delay_ms: u32,
    dry: bool,
    json: bool,
) -> Result<u8> {
    if port.eol.as_deref().is_some_and(|s| s != "none") {
        return Err(invalid("文件原样发送，不追加行尾"));
    }
    let mut bytes = Vec::new();
    File::open(file)?
        .take(16 * 1024 * 1024 + 1)
        .read_to_end(&mut bytes)?;
    if bytes.is_empty()
        || bytes.len() > 16 * 1024 * 1024
        || bytes.len().div_ceil(chunk as usize) > 65536
    {
        return Err(invalid("文件需为 1 字节至 16 MiB，最多 65536 包"));
    }
    let target = target(root, &port, dry)?;
    let steps = bytes
        .chunks(chunk as usize)
        .map(|part| {
            Frame::new(
                part.to_vec(),
                Duration::from_millis(delay_ms.into()),
                "raw",
                "none",
                None,
                None,
                false,
            )
        })
        .collect::<Result<Vec<_>>>()?;
    Plan {
        requested: &port.target,
        steps,
        count: 1,
        group: true,
        raw: false,
        json,
        dry,
        request: Request::default(),
    }
    .execute(target)
}
