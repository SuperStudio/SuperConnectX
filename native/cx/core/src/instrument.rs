//! 声明式字段解析。偏移从完整帧首字节起算，两个方向的字节永不拼在一起。
use crate::{bench::Recording, wire};
use serde::Deserialize;
use serde_json::{json, Value};

type Result<T> = std::result::Result<T, String>;
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Protocol {
    #[serde(default)]
    header: String,
    size: Option<usize>,
    length_at: Option<usize>,
    crc: Option<String>,
    fields: Vec<Field>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Field {
    name: String,
    kind: String,
    offset: usize,
    #[serde(default)]
    little: bool,
    #[serde(default)]
    bit: u32,
    bits: Option<u32>,
}
impl Field {
    fn width(&self) -> Result<usize> {
        let width = match self.kind.as_str() {
            "u8" | "i8" => 1,
            "u16" | "i16" => 2,
            "u32" | "i32" | "f32" => 4,
            "f64" => 8,
            _ => return Err(format!("{} 的字段类型无效", self.name)),
        };
        let bits = self.bits.unwrap_or(width * 8);
        if self.name.trim().is_empty()
            || self.name.len() > 64
            || self.offset >= wire::MAX_PACKET
            || bits == 0
            || bits > width * 8
            || self.bit > width * 8 - bits
            || (self.kind.starts_with('f') && self.bits.is_some())
        {
            return Err("字段名、偏移或位域无效".into());
        }
        Ok(width as usize)
    }
    fn read(&self, data: &[u8]) -> Result<Value> {
        let n = self.width()?;
        let bytes = data
            .get(self.offset..self.offset + n)
            .ok_or_else(|| format!("字段 {} 超出帧范围", self.name))?;
        let mut raw = 0u64;
        for i in 0..n {
            raw = (raw << 8) | bytes[if self.little { n - 1 - i } else { i }] as u64;
        }
        if self.kind.starts_with('f') {
            let f = if n == 4 {
                f32::from_bits(raw as u32) as f64
            } else {
                f64::from_bits(raw)
            };
            return Ok(if f.is_finite() {
                json!(f)
            } else {
                json!(f.to_string())
            });
        }
        let bits = self.bits.unwrap_or((n * 8) as u32);
        let value = (raw >> self.bit) & ((1 << bits) - 1);
        Ok(if self.kind.starts_with('i') {
            // 先截位再按截取后的最高位扩展符号，不能沿用原字的符号位。
            json!(((value << (64 - bits)) as i64) >> (64 - bits))
        } else {
            json!(value)
        })
    }
}
pub fn decode(p: Protocol, trace: Option<Recording>, input: &str, tx: bool) -> Result<Value> {
    let framer = Framer::new(p, vec![])?;
    let mut bytes = Vec::new();
    let mut dropped = 0;
    if let Some(trace) = trace {
        trace.validate()?;
        dropped = trace.dropped;
        for frame in trace.frames.into_iter().filter(|b| b.tx == tx) {
            if frame.masked {
                return Err("存在隐藏块，无法跨缺口拼帧".into());
            }
            // 录制块可达 64 KiB，不走限制为单个发送包的 parse_hex。
            for pair in frame.hex.split(' ') {
                bytes.push(u8::from_str_radix(pair, 16).map_err(crate::err)?)
            }
        }
    } else {
        bytes = wire::parse_hex(input)?
    }
    let mut frames = Vec::new();
    let mut total = 0;
    let stats = framer.scan(&bytes, |pos, frame, fields| {
        total += framer.p.fields.len();
        if frames.len() >= 2048 || total > 65536 {
            return Err("解析超过 2048 帧或 65536 个字段，请截取输入".into());
        }
        frames.push(json!({"offset":pos,"hex":wire::hex(frame),"fields":fields}));
        Ok(())
    })?;
    Ok(
        json!({"frames":frames,"skipped":stats.skipped,"invalid":stats.invalid,"pending":wire::hex(&bytes[stats.consumed..]),"dropped":dropped}),
    )
}
struct Stats {
    consumed: usize,
    skipped: usize,
    invalid: usize,
}
struct Framer {
    p: Protocol,
    header: Vec<u8>,
    tail: Vec<u8>,
    crc_len: usize,
    max: usize,
}
impl Framer {
    fn new(p: Protocol, tail: Vec<u8>) -> Result<Self> {
        let header = if p.header.trim().is_empty() {
            vec![]
        } else {
            wire::parse_hex(&p.header)?
        };
        let crc_len = match &p.crc {
            Some(k) => wire::checksum(k, &[])?.len(),
            None => 0,
        };
        let max = match (p.size, p.length_at) {
            (Some(n), None)
                if n > crc_len && n <= wire::MAX_PACKET && n >= header.len() + crc_len =>
            {
                n
            }
            (None, Some(i)) if i >= header.len() && i <= wire::MAX_PACKET - 256 - crc_len => {
                i + 256 + crc_len
            }
            _ => {
                return Err("选择固定总长 size 或单字节负载长度位置 lengthAt，帧最长 16 KiB".into())
            }
        };
        let mut names = std::collections::HashSet::new();
        if header.len() > 64 || p.fields.len() > 64 {
            return Err("帧头上限 64 字节，字段上限 64 个".into());
        }
        for field in &p.fields {
            if !names.insert(&field.name) || field.offset + field.width()? > max - crc_len {
                return Err("字段重名或超出有效帧长".into());
            }
        }
        Ok(Self {
            p,
            header,
            tail,
            crc_len,
            max,
        })
    }
    fn scan(
        &self,
        bytes: &[u8],
        mut visit: impl FnMut(usize, &[u8], Value) -> Result<()>,
    ) -> Result<Stats> {
        let (p, header, crc_len, max) = (&self.p, &self.header, self.crc_len, self.max);
        let (mut pos, mut skipped, mut invalid) = (0, 0, 0);

        // 寻头 → 等足长度 → 校验 → 解字段。坏校验只跳一字节，尾部恰好是帧头前缀时保留。
        while pos < bytes.len() {
            let tail = &bytes[pos..];
            if tail.len() < header.len() && header.starts_with(tail) {
                break;
            }
            if !tail.starts_with(header) {
                pos += 1;
                skipped += 1;
                continue;
            }
            let size = if let Some(i) = p.length_at {
                let Some(&len) = tail.get(i) else { break };
                i + 1 + usize::from(len) + crc_len
            } else {
                max
            };
            let Some(frame) = tail.get(..size) else { break };
            if !frame.ends_with(&self.tail) {
                pos += 1;
                skipped += 1;
                continue;
            }
            let payload = &frame[..size - crc_len];
            if let Some(kind) = &p.crc {
                if wire::checksum(kind, payload)? != frame[size - crc_len..] {
                    invalid += 1;
                    if invalid > 2048 {
                        return Err("连续校验失败过多，请核对协议".into());
                    }
                    pos += 1;
                    skipped += 1;
                    continue;
                }
            }
            let mut fields = json!({});
            for field in &p.fields {
                fields[&field.name] = field.read(payload)?
            }
            visit(pos, frame, fields)?;
            pos += size;
        }
        Ok(Stats {
            consumed: pos,
            skipped,
            invalid,
        })
    }
}

#[derive(Deserialize)]
#[serde(tag = "mode", rename_all = "camelCase", deny_unknown_fields)]
pub enum Input {
    Raw {
        kind: String,
        little: bool,
        names: Vec<String>,
    },
    JustFloat {
        names: Vec<String>,
    },
    Protocol {
        protocol: Protocol,
    },
    Text {
        names: Vec<String>,
    },
}
enum Decoder {
    Binary(Framer),
    Text(crate::transfer::Scope, Box<crate::serial::Codec>),
}
pub struct Wave {
    decoder: Decoder,
    pending: Vec<u8>,
}
impl Wave {
    pub fn new(input: Input, encoding: &str) -> Result<Self> {
        let packed = |names: Vec<String>, kind: String, little: bool, tail: Vec<u8>| {
            if !(1..=8).contains(&names.len()) {
                return Err("示波器支持 1–8 通道".into());
            }
            let mut fields = Vec::new();
            let mut offset = 0;
            for name in names {
                let field = Field {
                    name,
                    kind: kind.clone(),
                    little,
                    offset,
                    bit: 0,
                    bits: None,
                };
                offset += field.width()?;
                fields.push(field)
            }
            Framer::new(
                Protocol {
                    header: String::new(),
                    size: Some(offset + tail.len()),
                    length_at: None,
                    crc: None,
                    fields,
                },
                tail,
            )
        };
        let decoder = match input {
            Input::Text { names } => Decoder::Text(
                crate::transfer::Scope::new(&names)?,
                Box::new(crate::serial::Codec::new(&crate::serial::Params {
                    encoding: encoding.into(),
                    ..Default::default()
                })?),
            ),
            Input::Protocol { protocol } => {
                if !(1..=8).contains(&protocol.fields.len()) {
                    return Err("协议示波需要 1–8 个字段".into());
                }
                Decoder::Binary(Framer::new(protocol, vec![])?)
            }
            Input::Raw {
                names,
                kind,
                little,
            } => Decoder::Binary(packed(names, kind, little, vec![])?),
            Input::JustFloat { names } => {
                Decoder::Binary(packed(names, "f32".into(), true, vec![0, 0, 128, 127])?)
            }
        };
        Ok(Self {
            decoder,
            pending: vec![],
        })
    }
    pub fn push(&mut self, data: &[u8]) -> Result<Value> {
        let mut samples = std::collections::VecDeque::new();
        let mut omitted = 0;
        let mut emit = |value: Value| {
            if samples.len() == 4096 {
                samples.pop_front();
                omitted += 1
            }
            samples.push_back(value)
        };
        // 缓存只保留尚未形成完整采样的一段字节，不能把 read() 边界或 0D/0A 当成二进制帧边界。
        let mut continuous = 0;
        let (skipped, invalid) = match &mut self.decoder {
            Decoder::Binary(f) => {
                self.pending.extend_from_slice(data);
                // 有效帧 → 跳过噪声或坏校验 → 重新累积。只有最后一次缺口后的帧能合并做 FFT。
                // 末帧后跳过字节也算缺口，未收齐的合法帧头留到下一批，不会重置窗口。
                let mut next = 0;
                let stats = f.scan(&self.pending, |pos, frame, fields| {
                    continuous = if pos == next { continuous + 1 } else { 1 };
                    next = pos + frame.len();
                    emit(fields);
                    Ok(())
                })?;
                if stats.consumed != next {
                    continuous = 0;
                }
                self.pending.drain(..stats.consumed);
                (stats.skipped, stats.invalid)
            }
            Decoder::Text(scope, codec) => {
                for &b in codec.display(data) {
                    if matches!(b, 10 | 13) {
                        if !self.pending.is_empty() {
                            let pt = scope.sample(&String::from_utf8_lossy(&self.pending));
                            if pt.as_object().is_some_and(|v| !v.is_empty()) {
                                continuous += 1;
                                emit(pt)
                            }
                            self.pending.clear()
                        }
                    } else if self.pending.len() >= 65536 {
                        return Err("示波输入行超过 64 KiB".into());
                    } else {
                        self.pending.push(b)
                    }
                }
                (0, 0)
            }
        };
        Ok(json!({
            "samples": samples, "continuousSamples": continuous.min(samples.len()),
            "omitted": omitted, "pending": self.pending.len(), "skipped": skipped, "invalid": invalid
        }))
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Registers {
    pub address: u8,
    pub function: u8,
    pub start: u16,
    pub value: u16,
    pub transaction: Option<u16>,
}
impl Registers {
    pub fn request(&self) -> Result<Vec<u8>> {
        let mut bytes = vec![self.address, self.function];
        if self.function == 6 {
            if !(1..=247).contains(&self.address) {
                return Err("从站范围 1–247".into());
            }
        } else {
            crate::lab::modbus(self.address, self.function, self.start, self.value, None)?;
        }
        bytes.extend(self.start.to_be_bytes());
        bytes.extend(self.value.to_be_bytes());
        if let Some(id) = self.transaction {
            let mut tcp = id.to_be_bytes().to_vec();
            tcp.extend([0, 0, 0, 6]);
            tcp.extend(bytes);
            Ok(tcp)
        } else {
            bytes.extend(wire::checksum("modbus", &bytes)?);
            Ok(bytes)
        }
    }
    fn response(&self, raw: &[u8]) -> Result<Value> {
        let mut data = raw.to_vec();
        if let Some(id) = self.transaction {
            if raw.len() < 9
                || raw[..2] != id.to_be_bytes()
                || raw[2..4] != [0, 0]
                || usize::from(u16::from_be_bytes([raw[4], raw[5]])) + 6 != raw.len()
            {
                return Err("Modbus TCP 事务号、协议或长度不符".into());
            }
            data = raw[6..].to_vec();
            data.extend(wire::checksum("modbus", &data)?);
        }
        if self.function == 6 {
            if raw != self.request()? {
                return Err("未收到匹配的写入回执，请读回核对，勿重复写入".into());
            }
            return Ok(json!([self.value]));
        }
        Ok(crate::lab::modbus(
            self.address,
            self.function,
            self.start,
            self.value,
            Some(&wire::hex(&data)),
        )?["registers"]
            .take())
    }
    pub fn execute(
        &self,
        link: &mut impl crate::session::Link,
        stop: &std::sync::atomic::AtomicBool,
    ) -> Result<Value> {
        let bytes = self.request()?;
        crate::transfer::send(link, &bytes, stop)?;
        let begin = std::time::Instant::now();
        let mut frame = Vec::new();
        let mut block = [0; 512];
        // 先等功能码和字节数，再等足 RTU 或 MBAP 声明长度。异常帧比正常帧短。
        while begin.elapsed() < std::time::Duration::from_secs(2)
            && !stop.load(std::sync::atomic::Ordering::Relaxed)
        {
            let n = crate::transfer::read(link, &mut block)?;
            frame.extend_from_slice(&block[..n]);
            if frame.len() < 6 && self.transaction.is_some() || frame.len() < 3 {
                continue;
            }
            let size = if self.transaction.is_some() {
                6 + usize::from(u16::from_be_bytes([frame[4], frame[5]]))
            } else if frame[1] & 128 != 0 {
                5
            } else if self.function == 6 {
                8
            } else {
                5 + usize::from(frame[2])
            };
            if size > 260 {
                return Err("Modbus 长度超限".into());
            }
            if frame.len() >= size {
                return Ok(
                    json!({"request":wire::hex(&bytes),"response":wire::hex(&frame),"registers":self.response(&frame)?}),
                );
            }
        }
        Err("等待寄存器回执超时或已停止，请读回确认".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::bench::Recorder;
    #[test]
    fn registers_validate_tcp_transaction_and_confirmed_write() {
        let r = Registers {
            address: 1,
            function: 3,
            start: 10,
            value: 1,
            transaction: Some(7),
        };
        assert_eq!(
            wire::hex(&r.request().unwrap()),
            "00 07 00 00 00 06 01 03 00 0A 00 01"
        );
        assert_eq!(
            r.response(&[0, 7, 0, 0, 0, 5, 1, 3, 2, 1, 2]).unwrap(),
            json!([258])
        );
        assert!(r.response(&[0, 8, 0, 0, 0, 5, 1, 3, 2, 1, 2]).is_err());
        let w = Registers {
            transaction: None,
            function: 6,
            ..r
        };
        let mut frame = w.request().unwrap();
        assert_eq!(w.response(&frame).unwrap(), json!([1]));
        frame[5] = 2;
        assert!(w.response(&frame).is_err());
    }
    #[test]
    fn raw_scope_no_line_endings_keeps_sample_alignment() {
        let config = serde_json::from_value(
            json!({"mode":"raw","kind":"i16","little":true,"names":["A","B"]}),
        )
        .unwrap();
        let mut wave = Wave::new(config, "utf8").unwrap();
        assert_eq!(wave.push(&[0xfe, 0xff, 10]).unwrap()["pending"], 3);
        let got = wave.push(&[0, 0, 128, 255, 127]).unwrap();
        assert_eq!(
            got["samples"],
            json!([{"A":-2,"B":10},{"A":-32768,"B":32767}])
        );
        assert_eq!(got["pending"], 0);
        let config = serde_json::from_value(json!({"mode":"justFloat","names":["A"]})).unwrap();
        let mut wave = Wave::new(config, "utf8").unwrap();
        let out = wave
            .push(&[1, 2, 0, 0, 0x80, 0x3f, 0, 0, 0x80, 0x7f])
            .unwrap();
        assert_eq!(out["skipped"], 2);
        assert_eq!(out["samples"][0]["A"], 1.0);
    }
    #[test]
    fn scope_keeps_only_a_contiguous_fft_tail_after_lost_sync() {
        let input = serde_json::from_value(json!({"mode":"protocol","protocol":{
            "header":"AA","size":2,"fields":[{"name":"A","kind":"u8","offset":1}]
        }}))
        .unwrap();
        let mut wave = Wave::new(input, "utf8").unwrap();
        let half = [0xaa, 1, 0xaa, 2, 0xaa, 1, 0xaa, 0].repeat(4);
        let mixed = wave
            .push(&[half.as_slice(), &[0xff], &half].concat())
            .unwrap();
        // 同一批内的两段各 16 点不能拼成能测主频的 32 点。CLI 仍可逐点导出所有有效帧。
        assert_eq!(mixed["samples"].as_array().unwrap().len(), 32);
        assert_eq!(mixed["skipped"], 1);
        assert_eq!(mixed["continuousSamples"], 16);
        let end = wave.push(&[0xaa, 5, 0xff, 0xaa]).unwrap();
        assert_eq!(end["continuousSamples"], 0);
        assert_eq!(end["pending"], 1);
        let next = wave.push(&[6, 0xaa, 7]).unwrap();
        assert_eq!(next["continuousSamples"], 2);
        assert_eq!(next["skipped"], 0);
        let capped = wave.push(&[0xaa, 1].repeat(4100)).unwrap();
        assert_eq!(capped["continuousSamples"], 4096);
    }
    #[test]
    fn wave_text_or_template_no_false_zeroes_or_stale_frames() {
        let text = serde_json::from_value(json!({"mode":"text","names":["v","a"]})).unwrap();
        let mut wave = Wave::new(text, "utf8").unwrap();
        wave.push(b"v=-").unwrap();
        assert_eq!(
            wave.push(b"12\r\na=5\n").unwrap()["samples"],
            json!([{"v":-12.0},{"a":5.0}])
        );
        let p=serde_json::from_value(json!({"mode":"protocol","protocol":{"header":"AA","lengthAt":1,"fields":[{"name":"x","kind":"u8","offset":2}]}})).unwrap();
        let mut wave = Wave::new(p, "utf8").unwrap();
        assert_eq!(wave.push(&[0, 170, 1]).unwrap()["pending"], 2);
        assert_eq!(
            wave.push(&[13, 170, 1, 99]).unwrap()["samples"],
            json!([{"x":13},{"x":99}])
        );
        let p =
            serde_json::from_value(json!({"mode":"raw","kind":"u8","little":true,"names":["x"]}))
                .unwrap();
        let mut wave = Wave::new(p, "utf8").unwrap();
        let out = wave.push(&vec![42; 4100]).unwrap();
        assert_eq!(out["omitted"], 4);
        assert_eq!(out["samples"].as_array().unwrap().len(), 4096);
    }

    #[test]
    fn fragmented_rx_skips_tx_and_noise_and_retains_partial_header() {
        let p = serde_json::from_value(json!({"header":"AA 55","size":9,"fields":[
          {"name":"signed","offset":2,"kind":"i16","little":true},
          {"name":"flag","offset":4,"kind":"u8","bit":1,"bits":3},
          {"name":"temp","offset":5,"kind":"f32"}
        ]}))
        .unwrap();
        let mut trace = Recorder::default();
        trace.push(false, &[1, 170], false);
        trace.push(true, &[0, 0], false);
        let mut frame = vec![85, 254, 255, 6, 63, 128, 0, 0];
        frame.extend([170, 85, 1, 0, 0, 0, 0, 0, 0, 170]);
        trace.push(false, &frame, false);
        let result = decode(p, Some(trace.drain()), "", false).unwrap();
        assert_eq!(
            result["frames"][0]["fields"],
            json!({"signed":-2,"flag":3,"temp":1.0})
        );
        assert_eq!(result["frames"][1]["offset"], 10);
        assert_eq!(result["skipped"], 1);
        assert_eq!(result["pending"], "AA");
    }
    #[test]
    fn variable_frames_check_crc_and_reject_unsafe_offsets() {
        let p = |fields: Value| {
            serde_json::from_value(json!({"header":"AA","lengthAt":1,"crc":"bcc","fields":fields}))
                .unwrap()
        };
        let data = decode(
            p(json!([])),
            None,
            "AA 01 00 00 AA 01 01 AA AA 03 00",
            false,
        )
        .unwrap();
        assert_eq!(data["invalid"], 1);
        assert_eq!(data["pending"], "AA 03 00");
        assert_eq!(data["frames"][0]["hex"], "AA 01 01 AA");
        assert!(decode(
            p(json!([{"name":"x","kind":"i16","offset":65535}])),
            None,
            "AA 01 01 AA",
            false
        )
        .is_err());
        assert!(decode(
            p(json!([{"name":"x","kind":"u8","offset":0,"bits":0}])),
            None,
            "AA 01 01 AA",
            false
        )
        .is_err());
    }
}
