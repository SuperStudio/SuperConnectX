//! 串口参数、流式解码和 HEX 显示。计数与录制始终使用原始字节。
pub mod driver;
use encoding_rs::{Decoder, Encoding};
use serde::{Deserialize, Serialize};
use serialport::{DataBits, FlowControl, Parity, SerialPortBuilder, StopBits};
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct Params {
    pub data_bits: u8,
    pub stop_bits: f64,
    pub dtr: Option<bool>,
    pub rts: Option<bool>,
    pub read_timeout: u32,
    pub write_timeout: u32,
    pub packet_timeout: u32,
    pub parity: String,
    pub flow_control: String,
    pub encoding: String,
    pub hex_display_mode: bool,
}
impl Default for Params {
    fn default() -> Self {
        Self {
            data_bits: 8,
            stop_bits: 1.,
            dtr: None,
            rts: None,
            read_timeout: 0,
            write_timeout: 0,
            packet_timeout: 50,
            parity: "none".into(),
            flow_control: "none".into(),
            encoding: "utf8".into(),
            hex_display_mode: false,
        }
    }
}
impl Params {
    fn encoding(&self) -> Option<&'static Encoding> {
        match self.encoding.as_str() {
            "utf8" | "utf-8" | "ascii" | "latin1" => Some(encoding_rs::UTF_8),
            "utf16le" => Some(encoding_rs::UTF_16LE),
            "utf16be" => Some(encoding_rs::UTF_16BE),
            "latin2" => Some(encoding_rs::ISO_8859_2),
            "gb2312" | "gbk" | "gb18030" | "big5" | "shift-jis" | "euc-kr" | "koi8-r"
            | "windows-1251" | "windows-1252" | "iso-8859-5" => {
                Encoding::for_label(self.encoding.as_bytes())
            }
            _ => None,
        }
    }
    pub fn valid(&self) -> bool {
        (5..=8).contains(&self.data_bits)
            && matches!(self.stop_bits, 1. | 1.5 | 2.)
            && self.write_timeout <= 60000
            && self.read_timeout <= 60000
            && self.packet_timeout <= 60000
            && matches!(
                self.parity.as_str(),
                "none" | "odd" | "even" | "mark" | "space"
            )
            && matches!(self.flow_control.as_str(), "none" | "hardware" | "software")
            && self.encoding().is_some()
    }
    /// 应答断言不使用替换字符，避免无效字节被当作有效文本。
    pub fn decode_strict(&self, data: &[u8]) -> Option<String> {
        match self.encoding.as_str() {
            "ascii" if !data.is_ascii() => None,
            "latin1" => Some(data.iter().copied().map(char::from).collect()),
            _ => self
                .encoding()?
                .decode_without_bom_handling_and_without_replacement(data)
                .map(|s| s.into_owned()),
        }
    }
    pub fn configure(&self, builder: SerialPortBuilder) -> Result<SerialPortBuilder, String> {
        if !self.valid() {
            return Err("串口参数或编码不受支持".into());
        }
        Ok(builder
            .data_bits(data_bits(self.data_bits)?)
            .stop_bits(if self.stop_bits == 1.5 {
                StopBits::One
            } else {
                stop_bits(self.stop_bits)?
            })
            .parity(if matches!(self.parity.as_str(), "mark" | "space") {
                Parity::None
            } else {
                parity(&self.parity)?
            })
            .flow_control(flow_control(&self.flow_control)?))
    }
}
fn data_bits(n: u8) -> Result<DataBits, String> {
    n.try_into().map_err(|_| "数据位应为 5 至 8".into())
}
fn stop_bits(n: f64) -> Result<StopBits, String> {
    match n {
        1. => Ok(StopBits::One),
        2. => Ok(StopBits::Two),
        1.5 => Err("1.5 停止位需要 Windows 和 5 数据位".into()),
        _ => Err("停止位应为 1、1.5 或 2".into()),
    }
}
fn parity(value: &str) -> Result<Parity, String> {
    match value {
        "none" => Ok(Parity::None),
        "odd" => Ok(Parity::Odd),
        "even" => Ok(Parity::Even),
        "mark" | "space" => Err("当前系统不支持 Mark / Space 校验".into()),
        _ => Err("校验位不受支持".into()),
    }
}
fn flow_control(value: &str) -> Result<FlowControl, String> {
    match value {
        "none" => Ok(FlowControl::None),
        "hardware" => Ok(FlowControl::Hardware),
        "software" => Ok(FlowControl::Software),
        _ => Err("流控方式不受支持".into()),
    }
}

// 每次只更新用户选择的那一项，避免改编码时顺带改写波特率或驱动控制位。
#[derive(Clone, Deserialize)]
#[serde(tag = "field", content = "value", rename_all = "camelCase")]
pub enum Update {
    Baud(u32),
    DataBits(u8),
    StopBits(f64),
    Dtr(bool),
    Rts(bool),
    WriteTimeout(u32),
    Parity(String),
    FlowControl(String),
    Encoding(String),
    PacketTimeout(u32),
    HexDisplayMode(bool),
}

// 部分驱动会接受请求却保留旧参数，或者将数值取整。读回校验后才允许界面保存。
fn checked_change<P: ?Sized, T: Copy + Eq>(
    port: &mut P,
    desired: T,
    read: impl Fn(&P) -> serialport::Result<T>,
    write: impl Fn(&mut P, T) -> serialport::Result<()>,
) -> Result<(), String> {
    let previous = read(port).map_err(crate::err)?;
    if previous == desired {
        return Ok(());
    }
    let result = write(port, desired);
    let observed = read(port).ok();
    if result.is_ok() && observed == Some(desired) {
        return Ok(());
    }
    let why = result
        .err()
        .map(crate::err)
        .unwrap_or_else(|| "驱动返回的参数与选择不一致".to_string());
    if observed != Some(previous)
        && (write(port, previous).is_err() || read(port).ok() != Some(previous))
    {
        return Err(format!("{why}，无法确认恢复结果，请检查设备后重连"));
    }
    Err(why)
}
impl Update {
    pub fn apply_driver(self, port: &mut dyn serialport::SerialPort) -> Result<(), String> {
        match self {
            Self::Baud(0) => Err("波特率必须为正整数".into()),
            Self::Baud(n) => checked_change(port, n, |p| p.baud_rate(), |p, v| p.set_baud_rate(v)),
            Self::DataBits(n) => checked_change(
                port,
                data_bits(n)?,
                |p| p.data_bits(),
                |p, v| p.set_data_bits(v),
            ),
            Self::StopBits(n) => checked_change(
                port,
                stop_bits(n)?,
                |p| p.stop_bits(),
                |p, v| p.set_stop_bits(v),
            ),
            Self::Parity(v) => {
                checked_change(port, parity(&v)?, |p| p.parity(), |p, v| p.set_parity(v))
            }
            Self::FlowControl(v) => checked_change(
                port,
                flow_control(&v)?,
                |p| p.flow_control(),
                |p, v| p.set_flow_control(v),
            ),
            _ => Err("该参数不属于串口驱动".into()),
        }
    }
}

#[derive(Default)]
pub struct Codec {
    name: String,
    encoding: Option<&'static Encoding>,
    decoder: Option<Box<Decoder>>,
    hex: bool,
    buffer: String,
}
impl Codec {
    // Telnet 协商在传输层先剥离，剩下的正文与串口使用同一套流式编解码。
    pub fn telnet(encoding: &str) -> Result<Self, String> {
        Self::new(&Params {
            encoding: encoding.into(),
            ..Default::default()
        })
        .map_err(|_| "Telnet 编码不受支持".to_string())
    }

    pub fn new(p: &Params) -> Result<Self, String> {
        if !p.valid() {
            return Err("串口参数或编码不受支持".into());
        }
        let mut codec = Self {
            name: p.encoding.clone(),
            encoding: p
                .encoding()
                .filter(|_| !matches!(p.encoding.as_str(), "ascii" | "latin1")),
            ..Self::default()
        };
        codec.set_hex(p.hex_display_mode);
        Ok(codec)
    }
    pub fn set_encoding(&mut self, encoding: String) -> Result<(), String> {
        if encoding != self.name {
            // 先校验并创建新解码器。非法编码不能破坏旧解码器的跨包状态。
            *self = Self::new(&Params {
                encoding,
                hex_display_mode: self.hex,
                ..Default::default()
            })?;
        }
        Ok(())
    }
    pub fn set_hex(&mut self, enabled: bool) {
        self.hex = enabled;
        self.decoder = self
            .encoding
            .map(|enc| Box::new(enc.new_decoder_without_bom_handling()))
    }
    pub fn display<'a>(&'a mut self, input: &'a [u8]) -> &'a [u8] {
        self.buffer.clear();
        if self.hex {
            const HEX: &[u8] = b"0123456789ABCDEF";
            self.buffer.reserve(input.len() * 3);
            for b in input {
                self.buffer.push(HEX[(b >> 4) as usize] as char);
                self.buffer.push(HEX[(b & 15) as usize] as char);
                self.buffer.push(' ')
            }
        } else if let Some(d) = &mut self.decoder {
            self.buffer
                .reserve(d.max_utf8_buffer_length(input.len()).unwrap());
            let (result, _, _) = d.decode_to_string(input, &mut self.buffer, false);
            debug_assert_eq!(result, encoding_rs::CoderResult::InputEmpty);
        } else if matches!(self.name.as_str(), "ascii" | "latin1") {
            for &b in input {
                self.buffer.push(if self.name == "ascii" && b > 127 {
                    '�'
                } else {
                    b as char
                })
            }
        } else {
            return input;
        }
        self.buffer.as_bytes()
    }
    pub fn encode(&self, text: &str) -> Result<Vec<u8>, String> {
        let error = "当前编码无法表示输入内容";
        if self.name == "ascii" && !text.is_ascii() {
            return Err(error.into());
        }
        if self.name == "latin1" {
            return text
                .chars()
                .map(|c| u8::try_from(c).map_err(|_| error.to_owned()))
                .collect();
        }
        if self.name == "utf16le" {
            return Ok(text.encode_utf16().flat_map(u16::to_le_bytes).collect());
        }
        if self.name == "utf16be" {
            return Ok(text.encode_utf16().flat_map(u16::to_be_bytes).collect());
        }
        if matches!(self.name.as_str(), "utf8" | "utf-8") {
            return Ok(text.as_bytes().to_vec());
        }
        let Some(enc) = self.encoding else {
            return Ok(text.as_bytes().to_vec());
        };
        let (bytes, _, bad) = enc.encode(text);
        if bad {
            return Err(error.into());
        }
        Ok(bytes.into_owned())
    }
}
#[test]
fn split_gbk_and_hex() {
    let mut c = Codec::new(&Params {
        encoding: "gb2312".into(),
        ..Default::default()
    })
    .unwrap();
    assert_eq!(c.encode("中").unwrap(), [0xd6, 0xd0]);
    assert!(c.display(&[0xd6]).is_empty());
    assert_eq!(c.display(&[0xd0]), "中".as_bytes());
    c.set_hex(true);
    assert_eq!(c.display(&[0, 255]), b"00 FF ");
    assert!(!Params {
        stop_bits: 3.0,
        ..Default::default()
    }
    .valid());
}

#[test]
fn online_update_matches_ui_fields() {
    use serde_json::{from_value, json};
    // 固定界面送到 Tauri 的字段名和数值类型，防止合法选项只在某个下拉框里失效。
    for (field, value) in [
        ("baud", json!(230400)),
        ("dataBits", json!(7)),
        ("stopBits", json!(1.5)),
        ("dtr", json!(false)),
        ("rts", json!(true)),
        ("writeTimeout", json!(1000)),
        ("stopBits", json!(2)),
        ("parity", json!("even")),
        ("flowControl", json!("software")),
        ("encoding", json!("gbk")),
        ("packetTimeout", json!(0)),
        ("hexDisplayMode", json!(true)),
    ] {
        from_value::<Update>(json!({ "field": field, "value": value })).unwrap();
    }
    for invalid in [
        json!({ "field": "dataBits", "value": "7" }),
        json!({ "field": "packetTimeout", "value": -1 }),
        json!({ "field": "name", "value": "other" }),
    ] {
        assert!(from_value::<Update>(invalid).is_err());
    }
    assert!(data_bits(9).is_err());
    assert!(stop_bits(3.).is_err());
    assert!(parity("mark").is_err());
    assert!(flow_control("other").is_err());
}

#[test]
fn driver_change_checks_readback_and_recovers() {
    let mut rate = 9600u32;
    checked_change(
        &mut rate,
        115200,
        |p| Ok(*p),
        |p, n| {
            *p = n;
            Ok(())
        },
    )
    .unwrap();
    assert_eq!(rate, 115200);
    let refused = checked_change(
        &mut rate,
        3000000,
        |p| Ok(*p),
        |p, n| {
            *p = if n == 3000000 { 230400 } else { n };
            Ok(())
        },
    );
    assert!(refused.is_err());
    assert_eq!(rate, 115200);
    let failed = checked_change(
        &mut rate,
        9600,
        |p| Ok(*p),
        |_, _| {
            Err(serialport::Error::new(
                serialport::ErrorKind::Unknown,
                "拒绝写入",
            ))
        },
    );
    assert!(failed.unwrap_err().contains("拒绝写入"));
    assert_eq!(rate, 115200);

    // 驱动既不接受新值也无法复原时，需要明确提示，避免用户以为设备还在原速率。
    let uncertain = checked_change(
        &mut rate,
        9600,
        |p| Ok(*p),
        |p, _| {
            *p = 19200;
            Ok(())
        },
    );
    assert!(uncertain.unwrap_err().contains("无法确认恢复结果"));
}

#[test]
fn invalid_encoding_keeps_partial_character_and_hex_mode() {
    let mut codec = Codec::new(&Params::default()).unwrap();
    assert!(codec.display(&[0xe4]).is_empty());
    assert!(codec.set_encoding("unknown".into()).is_err());
    assert_eq!(codec.display(&[0xb8, 0xad]), "中".as_bytes());
    codec.set_hex(true);
    codec.set_encoding("gbk".into()).unwrap();
    assert_eq!(codec.display(&[0xab]), b"AB ");
    assert_eq!(codec.encode("中").unwrap(), [0xd6, 0xd0]);
}
