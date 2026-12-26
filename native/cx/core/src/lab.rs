//! 桌面调试台与 cx 共用的离线校验，不持有连接，也不读写用户文件。
use crate::{serial::Params, wire};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
type Result<T> = std::result::Result<T, String>;

pub fn modbus(
    address: u8,
    function: u8,
    start: u16,
    count: u16,
    reply: Option<&str>,
) -> Result<Value> {
    if !(1..=247).contains(&address)
        || !matches!(function, 3 | 4)
        || !(1..=125).contains(&count)
        || start.checked_add(count - 1).is_none()
    {
        return Err(
            "从站范围 1–247，支持功能码 03/04、1–125 个寄存器，末地址不能超过 65535".into(),
        );
    }
    let mut bytes = vec![address, function];
    bytes.extend(start.to_be_bytes());
    bytes.extend(count.to_be_bytes());
    bytes.extend(wire::checksum("modbus", &bytes)?);
    let mut result = json!({"request":wire::hex(&bytes),"start":start,"count":count});
    if let Some(raw) = reply {
        let data = wire::parse_hex(raw)?;
        if data.len() < 5 || wire::checksum("modbus", &data)? != [0, 0] {
            return Err("Modbus 应答不完整或 CRC 错误".into());
        }
        if data[0] != address {
            return Err("应答从站不匹配".into());
        }
        if data[1] == function | 0x80 {
            return Err(format!("Modbus 异常码 {:02X}", data[2]));
        }
        if data[1] != function
            || data[2] as u16 != count * 2
            || data.len() != 5 + count as usize * 2
        {
            return Err("功能码或寄存器字节数不匹配".into());
        }
        result["registers"] = json!(words(&data[3..data.len() - 2], false));
    }
    Ok(result)
}
fn words(bytes: &[u8], little: bool) -> Vec<u16> {
    bytes
        .as_chunks::<2>()
        .0
        .iter()
        .map(|b| {
            if little {
                u16::from_le_bytes(*b)
            } else {
                u16::from_be_bytes(*b)
            }
        })
        .collect()
}

// 帧头、长度域、负载、校验后缀。长度位置从零计数，单字节长度只描述负载。
pub fn frame(
    raw: &str,
    header: &str,
    length_at: Option<usize>,
    little: bool,
    crc: Option<&str>,
) -> Result<Value> {
    let data = wire::parse_hex(raw)?;
    let header = if header.trim().is_empty() {
        vec![]
    } else {
        wire::parse_hex(header)?
    };
    if !data.starts_with(&header) {
        return Err("帧头不匹配".into());
    }
    let end = if let Some(kind) = crc {
        let n = wire::checksum(kind, &[])?.len();
        let end = data.len().checked_sub(n).ok_or("校验后缀不完整")?;
        if end == 0 || wire::checksum(kind, &data[..end])? != data[end..] {
            return Err("校验失败".into());
        }
        end
    } else {
        data.len()
    };
    let start = if let Some(i) = length_at {
        if i < header.len() || i >= end || usize::from(data[i]) != end - i - 1 {
            return Err("长度位置或负载长度错误".into());
        }
        i + 1
    } else {
        header.len()
    };
    let payload = data.get(start..end).ok_or("帧头超过有效内容")?;
    Ok(
        json!({"bytes":data.len(),"payload":wire::hex(payload),"decimal":payload,"text":String::from_utf8_lossy(payload),
        "words":words(payload,little),"checksum":wire::hex(&data[end..])}),
    )
}

// 只拆分行首时间，避免把设备正文中的数字当作时间戳。日期和时刻保持原有本地时区。
pub(crate) fn split_time(line: &str) -> (&str, &str) {
    let text = line.trim_start_matches('[');
    let prefix = if text.as_bytes().get(4) == Some(&b'-') && text.as_bytes().get(7) == Some(&b'-') {
        11
    } else {
        0
    };
    let Some(clock) = text.get(prefix..) else {
        return ("", line);
    };
    if clock.len() < 8
        || !clock.bytes().take(8).enumerate().all(|(i, b)| {
            if i == 2 || i == 5 {
                b == b':'
            } else {
                b.is_ascii_digit()
            }
        })
    {
        return ("", line);
    }
    let mut end = prefix + 8;
    if text.as_bytes().get(end) == Some(&b'.') {
        end += 1 + text[end + 1..]
            .bytes()
            .take_while(u8::is_ascii_digit)
            .count();
    }
    (
        &text[..end],
        text[end..].trim_start_matches(']').trim_start(),
    )
}

// 设备可能只发 CR，桌面读取文件时还会去掉开头的 BOM。计数、对比和诊断共用行边界，
// 否则同一条告警在不同入口的行号会错位，纯 CR 日志也会绕过行数限制。
pub(crate) fn log_lines(text: &str) -> impl Iterator<Item = &str> {
    let mut rest = text.strip_prefix('\u{feff}').unwrap_or(text);
    std::iter::from_fn(move || {
        if rest.is_empty() {
            return None;
        }
        let Some(end) = rest.find(['\r', '\n']) else {
            return Some(std::mem::take(&mut rest));
        };
        let (line, tail) = rest.split_at(end);
        rest = tail.strip_prefix("\r\n").unwrap_or(&tail[1..]);
        Some(line)
    })
}

pub(crate) fn log_line_count(files: &[String]) -> Result<usize> {
    let count = files
        .iter()
        .flat_map(|s| log_lines(s))
        .take(100_001)
        .count();
    if count > 100_000 {
        return Err("请先截取至 10 万行以内".into());
    }
    Ok(count)
}

pub fn trace(files: &[String], compare: bool, ignore_time: bool) -> Result<Value> {
    if files.is_empty()
        || files.len() > 32
        || (compare && files.len() != 2)
        || files.iter().map(String::len).sum::<usize>() > 8 * 1024 * 1024
    {
        return Err("合并需 1–32 份日志，对比需两份，合计最多 8 MiB".into());
    }
    log_line_count(files)?;
    if !compare {
        let mut rows = Vec::new();
        for (source, file) in files.iter().enumerate() {
            for (i, line) in log_lines(file).enumerate() {
                rows.push((split_time(line).0, source, i + 1, line));
            }
        }
        rows.sort_by_key(|row| row.0);
        return Ok(Value::Array(rows.into_iter().map(|(time,source,line,text)|json!({"time":time,"source":source,"line":line,"text":text})).collect()));
    }
    fn lines(s: &str, ignore_time: bool) -> Vec<(&str, &str)> {
        log_lines(s)
            .map(|line| {
                (
                    line,
                    if ignore_time {
                        split_time(line).1
                    } else {
                        line
                    },
                )
            })
            .collect()
    }
    let (a, b) = (lines(&files[0], ignore_time), lines(&files[1], ignore_time));
    let (mut i, mut j) = (0, 0);
    let mut diff = vec![];
    // 只向后找 32 行同步点，避免大文件按行数平方分配内存。
    while i < a.len() || j < b.len() {
        let (mut left, mut right) = (a.get(i), b.get(j));
        if let (Some(x), Some(y)) = (left, right) {
            if x.1 == y.1 {
                i += 1;
                j += 1;
                continue;
            }
            for skip in 1..=32 {
                if b.get(j + skip).is_some_and(|v| v.1 == x.1) {
                    left = None;
                    break;
                }
                if a.get(i + skip).is_some_and(|v| v.1 == y.1) {
                    right = None;
                    break;
                }
            }
        }
        diff.push(json!({"leftLine":left.map(|_|i+1),"rightLine":right.map(|_|j+1),"left":left.map(|x|x.0),"right":right.map(|x|x.0)}));
        i += usize::from(left.is_some());
        j += usize::from(right.is_some());
    }
    Ok(Value::Array(diff))
}

#[derive(Deserialize, Default, Serialize, Clone)]
#[serde(default, deny_unknown_fields, rename_all = "camelCase")]
pub struct Step {
    pub send: String,
    pub hex: bool,
    pub eol: Option<String>,
    pub crc: Option<String>,
    pub expect: Option<String>,
    pub expect_regex: Option<String>,
    pub fail_on: Vec<String>,
    pub timeout_ms: Option<u64>,
    pub delay_ms: u64,
}
pub struct Prepared {
    pub step: Step,
    pub bytes: Vec<u8>,
    pub eol: String,
    pub timeout_ms: u64,
}
fn expand(mut text: &str, vars: &HashMap<&str, &str>) -> Result<String> {
    let mut out = String::new();
    while let Some((prefix, rest)) = text.split_once("${") {
        let (name, tail) = rest.split_once('}').ok_or("变量未闭合")?;
        out.push_str(prefix);
        out.push_str(vars.get(name).ok_or("缺少变量")?);
        if out.len() > 65536 {
            return Err("变量展开超限".into());
        }
        text = tail;
    }
    out.push_str(text);
    Ok(out)
}
pub fn prepare(
    rows: Vec<Step>,
    variables: &[String],
    params: &Params,
    default_eol: &str,
) -> Result<Vec<Prepared>> {
    let mut vars = HashMap::new();
    for pair in variables {
        let (key, value) = pair.split_once('=').ok_or("变量格式为 KEY=VALUE")?;
        if key.is_empty() || vars.insert(key, value).is_some() {
            return Err("变量名为空或重复".into());
        }
    }
    if !(1..=256).contains(&rows.len()) {
        return Err("脚本需要 1 至 256 步".into());
    }
    rows.into_iter()
        .map(|mut step| {
            let timeout_ms = step.timeout_ms.unwrap_or(2000);
            if !(1..=600000).contains(&timeout_ms)
                || step.delay_ms > 600000
                || step.expect.is_some() && step.expect_regex.is_some()
                || !step.fail_on.is_empty() && step.expect.is_none() && step.expect_regex.is_none()
            {
                return Err("步骤超时、延时或应答条件无效".into());
            }
            step.send = expand(&step.send, &vars)?;
            step.expect = step.expect.map(|s| expand(&s, &vars)).transpose()?;
            for text in step
                .expect
                .iter()
                .chain(step.expect_regex.iter())
                .chain(step.fail_on.iter())
            {
                if text.is_empty() || text.len() > 4096 || text.contains(['\r', '\n']) {
                    return Err("应答条件需为非空单行，最多 4096 字节".into());
                }
            }
            let eol = step.eol.clone().unwrap_or_else(|| {
                if step.hex {
                    "none".into()
                } else {
                    default_eol.into()
                }
            });
            let bytes = wire::frame(params, &step.send, step.hex, &eol, step.crc.as_deref())?;
            Ok(Prepared {
                step,
                bytes,
                eol,
                timeout_ms,
            })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn registers_check_station_crc_count_and_exceptions() {
        assert_eq!(
            modbus(1, 3, 0, 2, None).unwrap()["request"],
            "01 03 00 00 00 02 C4 0B"
        );
        let reply = |mut bytes: Vec<u8>| {
            bytes.extend(wire::checksum("modbus", &bytes).unwrap());
            wire::hex(&bytes)
        };
        let valid = reply(vec![1, 3, 4, 0, 9, 1, 0]);
        assert_eq!(
            modbus(1, 3, 0, 2, Some(&valid)).unwrap()["registers"],
            json!([9, 256])
        );
        for invalid in [
            "01 03 00 00",
            &reply(vec![1, 3, 2, 0, 9]),
            &reply(vec![2, 3, 4, 0, 9, 1, 0]),
            &reply(vec![1, 131, 2]),
        ] {
            assert!(modbus(1, 3, 0, 2, Some(invalid)).is_err());
        }
        assert!(modbus(1, 4, 65535, 2, None).is_err());
        assert!(modbus(0, 3, 0, 0, None).is_err());
    }

    #[test]
    fn packet_checks_length_header_endian_and_checksum() {
        let parsed = frame("AA 02 01 02 AB", "AA", Some(1), true, Some("bcc")).unwrap();
        assert_eq!(parsed["words"], json!([513]));
        assert_eq!(
            frame("01 02", "", None, false, None).unwrap()["words"],
            json!([258])
        );
        for invalid in ["AB 02 01 02", "AA 05 00", "AA"] {
            assert!(frame(invalid, "AA", Some(1), false, None).is_err());
        }
        assert!(frame("AA 01 01 00", "AA", Some(1), true, Some("bcc")).is_err());
    }

    #[test]
    fn trace_counts_cr_lf_and_crlf_consistently() {
        let files = ["\u{feff}A\rB\r\n\rC\nD".into(), "A\nB\n\nC\nD\n".into()];
        assert_eq!(trace(&files, true, false).unwrap(), json!([]));
        let merged = trace(&files[..1], false, false).unwrap();
        assert_eq!(merged[2]["text"], "");
        assert_eq!(merged[4]["text"], "D");
        assert_eq!(merged[4]["line"], 5);
        assert!(trace(&["\r".repeat(100_001)], false, false).is_err());
    }

    #[test]
    fn trace_diff_resyncs_and_merge_is_stable() {
        let sources = vec![
            "[12:00:01.002] A\n[12:00:02.000] B".into(),
            "[12:00:00.002] A\n[12:00:01.003] X\n[12:00:02.000] B".into(),
        ];
        let diff = trace(&sources, true, true).unwrap();
        assert_eq!(diff.as_array().unwrap().len(), 1);
        assert_eq!(diff[0]["right"], "[12:00:01.003] X");
        let ordered = trace(&sources, false, false).unwrap();
        assert_eq!(ordered[0]["source"], 1);
        assert_eq!(ordered[3]["source"], 0);
        assert!(trace(&[], true, false).is_err());
    }
}
