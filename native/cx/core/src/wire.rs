//! 发送前一次性完成编码、行尾和校验。校验针对最终字节，HEX 缺省没有行尾。
use crate::serial::{Codec, Params};
pub const MAX_PACKET: usize = 16 * 1024;
pub const MAX_REPLY: usize = 64 * 1024;

pub fn hex(bytes: &[u8]) -> String {
    bytes
        .iter()
        .map(|b| format!("{b:02X}"))
        .collect::<Vec<_>>()
        .join(" ")
}
pub fn parse_hex(text: &str) -> Result<Vec<u8>, String> {
    let raw: Vec<_> = text.bytes().filter(|c| !c.is_ascii_whitespace()).collect();
    if raw.is_empty()
        || raw.len() > MAX_PACKET * 2
        || !raw.len().is_multiple_of(2)
        || !raw.iter().all(u8::is_ascii_hexdigit)
    {
        return Err("HEX 必须是完整字节，最多 16384 字节".into());
    }
    raw.as_chunks::<2>()
        .0
        .iter()
        .map(|p| u8::from_str_radix(std::str::from_utf8(p).unwrap(), 16).map_err(crate::err))
        .collect()
}
pub fn checksum(kind: &str, bytes: &[u8]) -> Result<Vec<u8>, String> {
    let sum = || bytes.iter().fold(0u8, |a, &b| a.wrapping_add(b));
    Ok(match kind.to_ascii_lowercase().as_str() {
        "modbus" | "crc-16/modbus" => {
            let mut r = 0xffffu16;
            for b in bytes {
                r ^= *b as u16;
                for _ in 0..8 {
                    r = if r & 1 == 1 {
                        (r >> 1) ^ 0xa001
                    } else {
                        r >> 1
                    }
                }
            }
            r.to_le_bytes().to_vec()
        }
        "bcc" | "xor" => vec![bytes.iter().fold(0u8, |a, b| a ^ b)],
        "sum8" => vec![sum()],
        "lrc" => vec![sum().wrapping_neg()],
        _ => return Err("校验算法支持 modbus、bcc、sum8、lrc".into()),
    })
}
pub fn ending(name: &str) -> Result<&'static str, String> {
    match name.to_ascii_lowercase().as_str() {
        "crlf" => Ok("\r\n"),
        "cr" => Ok("\r"),
        "lf" => Ok("\n"),
        "none" => Ok(""),
        _ => Err("行尾支持 crlf、cr、lf 或 none".into()),
    }
}
pub fn frame(
    params: &Params,
    text: &str,
    hex: bool,
    eol: &str,
    crc: Option<&str>,
) -> Result<Vec<u8>, String> {
    let tail = ending(eol)?;
    if text.is_empty() {
        return Err("发送内容不能为空".into());
    }
    let mut out = if hex {
        let mut bytes = parse_hex(text)?;
        bytes.extend_from_slice(tail.as_bytes());
        bytes
    } else {
        Codec::new(params)?.encode(&format!("{text}{tail}"))?
    };
    if let Some(kind) = crc {
        out.extend(checksum(kind, &out)?)
    }
    if !(1..=MAX_PACKET).contains(&out.len()) {
        return Err("最终发送帧必须为 1 至 16384 字节".into());
    }
    Ok(out)
}
#[test]
fn packet_boundaries_and_crc() {
    let p = Params::default();
    assert_eq!(
        hex(&frame(&p, "01 03 00 00 00 02", true, "none", Some("modbus")).unwrap()),
        "01 03 00 00 00 02 C4 0B"
    );
    assert_eq!(
        frame(&p, "41", true, "cr", Some("bcc")).unwrap(),
        [65, 13, 76]
    );
    assert_eq!(frame(&p, "AT", false, "crlf", None).unwrap(), b"AT\r\n");
    assert!(frame(&p, &"x".repeat(MAX_PACKET), false, "none", None).is_ok());
    assert!(frame(&p, &"x".repeat(MAX_PACKET), false, "lf", None).is_err());
    assert!(parse_hex("1").is_err());
    assert!(parse_hex("0a a😀").is_err());
}
