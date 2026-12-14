//! 与桌面 DataCheckEngine 使用同一份目录及窄位宽查表规则。
use serde::Deserialize;
use std::sync::LazyLock;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Algorithm {
    name: String,
    hash_size: u32,
    poly: String,
    init: String,
    ref_in: bool,
    ref_out: bool,
    xor_out: String,
    extra: Option<String>,
}

static CATALOG: LazyLock<Vec<Algorithm>> = LazyLock::new(|| {
    serde_json::from_str(include_str!(
        "../../../../apps/superconnectx/src/core/crc.json"
    ))
    .expect("内置 CRC 参数表格式错误")
});

pub fn names() -> impl Iterator<Item = &'static str> {
    CATALOG.iter().map(|a| a.name.as_str())
}

pub fn compute(name: &str, bytes: &[u8]) -> Result<Vec<u8>, String> {
    let a = CATALOG
        .iter()
        .find(|a| a.name.eq_ignore_ascii_case(name))
        .ok_or_else(|| "未知校验算法，请查看 cx capabilities --json".to_string())?;
    let number =
        |s: &str| u64::from_str_radix(s.trim_start_matches("0x"), 16).expect("内置 CRC 参数无效");
    let width = a.hash_size;
    let mask = u64::MAX >> (64 - width);
    let reverse = |v: u64| v.reverse_bits() >> (64 - width);
    let poly = number(&a.poly);
    let shift = width.saturating_sub(8);
    let table: [u64; 256] = std::array::from_fn(|i| {
        let mut x = if a.ref_in {
            reverse(i as u64)
        } else {
            (i as u64) << shift
        };
        for _ in 0..8 {
            let feedback = if x & (1 << (width - 1)) != 0 { poly } else { 0 };
            x = ((x << 1) ^ feedback) & mask;
        }
        if a.ref_in {
            reverse(x)
        } else {
            x
        }
    });
    let mut value = number(&a.init);
    if a.ref_in {
        value = reverse(value);
    }
    for &b in bytes {
        let (index, next) = if a.ref_in {
            (value, value >> 8)
        } else {
            (value >> shift, value << 8)
        };
        value = (table[(index as u8 ^ b) as usize] ^ next) & mask;
    }
    if a.ref_in != a.ref_out {
        value = reverse(value);
    }
    let mut out = ((value ^ number(&a.xor_out)) & mask).to_be_bytes()
        [8 - width.div_ceil(8) as usize..]
        .to_vec();
    if a.extra.as_deref() == Some("swap16") {
        out.reverse();
    }
    Ok(out)
}

#[test]
fn reference_checks() {
    assert_eq!(names().count(), 105);
    for (name, hex) in [
        ("CRC-64/ECMA-182", "6C 40 DF 5F 0B 49 73 47"),
        ("CRC-16/MODBUS-LE", "37 4B"),
        ("crc-32", "CB F4 39 26"),
    ] {
        assert_eq!(crate::wire::hex(&compute(name, b"123456789").unwrap()), hex);
    }
    assert!(compute("unknown", b"").is_err());
}
