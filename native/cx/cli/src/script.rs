//! 声明式步骤，仅替换显式变量。所有帧和断言预先校验，不运行外部命令。
use crate::{
    args::{PortArgs, Request},
    device::Target,
    invalid, network,
    request::{Frame, Plan},
};
use anyhow::Result;
use scx_core::{storage, wire};
use serde::Deserialize;
use std::{collections::HashMap, fs::File, path::PathBuf, time::Duration};

#[derive(Deserialize, Default)]
#[serde(default, deny_unknown_fields, rename_all = "camelCase")]
struct Step {
    send: String,
    hex: bool,
    eol: Option<String>,
    crc: Option<String>,
    expect: Option<String>,
    expect_regex: Option<String>,
    fail_on: Vec<String>,
    timeout_ms: Option<u64>,
    delay_ms: u64,
}
fn expand(mut text: &str, vars: &HashMap<&str, &str>) -> Result<String> {
    let mut out = String::new();
    while let Some((prefix, rest)) = text.split_once("${") {
        let (name, tail) = rest.split_once('}').ok_or_else(|| invalid("变量未闭合"))?;
        out.push_str(prefix);
        out.push_str(vars.get(name).ok_or_else(|| invalid("缺少 --var 变量"))?);
        if out.len() > 65536 {
            return Err(invalid("变量展开超限"));
        }
        text = tail;
    }
    out.push_str(text);
    Ok(out)
}
pub fn run(
    root: Option<PathBuf>,
    port: PortArgs,
    file: PathBuf,
    variables: Vec<String>,
    dry: bool,
    json: bool,
) -> Result<u8> {
    let mut vars = HashMap::new();
    for pair in &variables {
        let (k, v) = pair
            .split_once('=')
            .ok_or_else(|| invalid("变量格式为 KEY=VALUE"))?;
        if k.is_empty() || vars.insert(k, v).is_some() {
            return Err(invalid("变量名为空或重复"));
        }
    }
    let bytes = storage::bounded(File::open(file)?).map_err(invalid)?;
    let rows: Vec<Step> = serde_json::from_slice(&bytes)
        .map_err(|e| invalid(format!("脚本格式错误，第 {} 行", e.line())))?;
    if !(1..=256).contains(&rows.len()) {
        return Err(invalid("脚本需要 1 至 256 步"));
    }
    let target = if port.target.contains("://") {
        network::target(&port)?
    } else {
        Target::resolve(root, &port, dry)?
    };
    let mut steps = Vec::new();
    for row in rows {
        let ms = row.timeout_ms.unwrap_or(2000);
        if !(1..=600000).contains(&ms)
            || row.delay_ms > 600000
            || row.expect.is_some() && row.expect_regex.is_some()
        {
            return Err(invalid("步骤超时、延时或应答条件无效"));
        }
        let eol = row.eol.as_deref().unwrap_or(if row.hex {
            "none"
        } else {
            target.prefs.ending()
        });
        let crc = row.crc.as_deref();
        let bytes = wire::frame(
            &target.prefs.params,
            &expand(&row.send, &vars)?,
            row.hex,
            eol,
            crc,
        )
        .map_err(invalid)?;
        let mut frame = Frame::new(
            bytes,
            Duration::from_millis(row.delay_ms),
            if row.hex { "hex" } else { "text" },
            eol,
            crc,
            None,
            false,
        )?;
        frame.condition = Some(Request {
            expect: row.expect.map(|v| expand(&v, &vars)).transpose()?,
            expect_regex: row.expect_regex,
            fail_on: row.fail_on,
            timeout: Duration::from_millis(ms),
            ..Default::default()
        });
        steps.push(frame);
    }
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
