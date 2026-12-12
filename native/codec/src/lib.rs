// 原始缓冲区由调用方持有，未完成行留到下一批拼接。
use memchr::memchr2_iter;
use napi::bindgen_prelude::BufferSlice;
use napi_derive::napi;

#[napi(object)]
pub struct Batch {
    pub data: String,
    pub count: u32,
    pub consumed: u32,
}

#[napi]
pub fn split(input: BufferSlice<'_>) -> Batch {
    let mut data = String::new();
    let mut count = 0;
    let mut start = 0;
    for end in memchr2_iter(b'\r', b'\n', &input) {
        if input[end] == b'\r' && end + 1 == input.len() {
            break;
        }
        if end > start {
            if count == 0 {
                data.reserve(input.len());
            } else {
                data.push('\n');
            }
            data.push_str(&String::from_utf8_lossy(&input[start..end]));
            count += 1;
        }
        start = end + 1;
    }
    Batch {
        data,
        count,
        consumed: start as u32,
    }
}

/// 按原始字节转换整批数据，保留 CR、LF、NUL 等控制字符。
#[napi]
pub fn hex(input: BufferSlice<'_>) -> String {
    const DIGITS: &[u8] = b"0123456789ABCDEF";
    let mut text = String::with_capacity(input.len() * 3);
    for &byte in input.iter() {
        if !text.is_empty() {
            text.push(' ');
        }
        text.push(DIGITS[(byte >> 4) as usize] as char);
        text.push(DIGITS[(byte & 15) as usize] as char);
    }
    text
}

/// 复用应用已有的多项式查找表，更新 CRC 寄存器。
/// 初始和最终位反转、最终异或以及输出字节序仍由 TypeScript 处理。
#[napi]
pub fn crc_update(
    input: &[u8],
    table: &[u64],
    initial: napi::bindgen_prelude::BigInt,
    width: u32,
    reflected: bool,
) -> napi::Result<napi::bindgen_prelude::BigInt> {
    let (negative, mut state, lossless) = initial.get_u64();
    if table.len() != 256 || !(1..=64).contains(&width) || negative || !lossless {
        return Err(napi::Error::from_reason("Invalid CRC parameters"));
    }
    let mask = u64::MAX >> (64 - width);
    if reflected {
        for &byte in input {
            let index = (state as u8 ^ byte) as usize;
            state = (table[index] ^ (state >> 8)) & mask;
        }
    } else {
        let shift = width.saturating_sub(8);
        for &byte in input {
            let index = ((state >> shift) as u8 ^ byte) as usize;
            state = (table[index] ^ (state << 8)) & mask;
        }
    }
    Ok(state.into())
}

#[napi(object)]
pub struct Utf16Batch {
    pub data: napi::bindgen_prelude::Utf16String,
    pub count: u32,
    pub consumed: u32,
}

/// 按码元而不是字节查找换行。直接返回 JS 的 UTF-16，保留孤立代理项。
#[napi]
pub fn split_utf16(input: BufferSlice<'_>, little: bool, strip_bom: bool) -> Utf16Batch {
    let read = |&bytes: &[u8; 2]| {
        if little {
            u16::from_le_bytes(bytes)
        } else {
            u16::from_be_bytes(bytes)
        }
    };
    let mut data = Vec::new();
    let mut count = 0;
    let mut start = 0;
    let (units, _) = input.as_chunks::<2>();
    for (i, pair) in units.iter().enumerate() {
        if !matches!(read(pair), 10 | 13) {
            continue;
        }
        let mut line = &units[start..i];
        // iconv-lite 每行解码时会移除开头的 BOM，Node 原生编码会保留。
        if strip_bom && !line.is_empty() && read(&line[0]) == 0xfeff {
            line = &line[1..];
        }
        if !line.is_empty() {
            if count == 0 {
                data.reserve(input.len() / 2);
            } else {
                data.push(10);
            }
            data.extend(line.iter().map(read));
            count += 1;
        }
        start = i + 1;
    }
    Utf16Batch {
        data: data.into(),
        count,
        consumed: (start * 2) as u32,
    }
}

/// 累加和使用宽寄存器，最后一次性折叠。非零的 65535 倍数须保留为 65535。
#[napi]
pub fn checksum(input: &[u8], mode: String) -> napi::Result<u32> {
    if mode == "xor" {
        return Ok(input.iter().fold(0u8, |acc, b| acc ^ b) as u32);
    }
    let sum: u64 = input.iter().map(|&b| b as u64).sum();
    match mode.as_str() {
        "sum8" => Ok(sum as u8 as u32),
        "sum16" => Ok(if sum == 0 {
            0
        } else {
            ((sum - 1) % 65535 + 1) as u32
        }),
        _ => Err(napi::Error::from_reason("Invalid checksum mode")),
    }
}

mod terminal;
