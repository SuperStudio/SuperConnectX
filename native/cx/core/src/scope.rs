//! 示波测量。采样时钟由用户或内置信号源给定，不用波特率或系统 read 次数推算 ADC 时钟。
use serde::Deserialize;
use serde_json::{json, Value};
use std::f64::consts::TAU;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Signal {
    pub shape: String,
    pub frequency: f64,
    pub amplitude: f64,
    pub duty: f64,
    pub phase: f64,
}

fn synthesize(s: Signal, rate: f64) -> Result<Vec<f64>, String> {
    if !(0.0 < s.frequency
        && s.frequency < rate / 2.
        && s.amplitude > 0.
        && s.amplitude <= 1e12
        && (1.0..=99.).contains(&s.duty)
        && s.phase.is_finite())
    {
        return Err("频率需大于零且低于采样率一半，幅度需为正，占空比 1–99%".into());
    }
    (0..4096)
        .map(|i| {
            let t = (i as f64 * s.frequency / rate + s.phase).rem_euclid(1.);
            let v = match s.shape.as_str() {
                "sine" => (t * TAU).sin(),
                "square" => {
                    if t < s.duty / 100. {
                        1.
                    } else {
                        -1.
                    }
                }
                "triangle" => 1. - 4. * (t - 0.5).abs(),
                "saw" => 2. * t - 1.,
                _ => return Err("未知信号波形".into()),
            };
            Ok(v * s.amplitude)
        })
        .collect()
}
fn spectrum(data: &[f64], mean: f64) -> Vec<f64> {
    let n = data.len();
    let mut x = vec![(0., 0.); n];
    // 去均值 → 周期 Hann 窗 → 二进制倒序 → 基 2 蝶形。单边幅值补偿窗增益，直流和 Nyquist 不加倍。
    for (i, v) in data.iter().enumerate() {
        let index = i.reverse_bits() >> (usize::BITS - n.trailing_zeros());
        x[index].0 = (v - mean) * (0.5 - 0.5 * (TAU * i as f64 / n as f64).cos());
    }
    let mut size = 2;
    while size <= n {
        let half = size / 2;
        for group in x.chunks_exact_mut(size) {
            for i in 0..half {
                let (sin, cos) = (-TAU * i as f64 / size as f64).sin_cos();
                let (a, b) = group[i + half];
                let (c, d) = group[i];
                let (r, j) = (a * cos - b * sin, a * sin + b * cos);
                group[i] = (c + r, d + j);
                group[i + half] = (c - r, d - j);
            }
        }
        size *= 2;
    }
    x[..=n / 2]
        .iter()
        .enumerate()
        .map(|(i, (a, b))| a.hypot(*b) * if i == 0 || i == n / 2 { 2. } else { 4. } / n as f64)
        .collect()
}
pub fn analyze(input: &[f64], rate: f64, signal: Option<Signal>) -> Result<Value, String> {
    if !(0.001..=1e10).contains(&rate)
        || input.len() > 65536
        || input.iter().any(|v| !v.is_finite() || v.abs() > 1e100)
    {
        return Err("采样率或样本值超出范围".into());
    }
    let generated = signal.map(|s| synthesize(s, rate)).transpose()?;
    let samples = generated.as_deref().unwrap_or(input);
    let n = if samples.is_empty() {
        0
    } else {
        1usize << samples.len().min(8192).ilog2()
    };
    let data = &samples[samples.len() - n..];
    let mut result = json!({"n":n,"rate":rate,"spectrum":[],"frequency":null,"periodMs":null});
    if n > 0 {
        let mean = data.iter().sum::<f64>() / n as f64;
        let rms = (data.iter().map(|x| x * x).sum::<f64>() / n as f64).sqrt();
        let max = data.iter().copied().fold(f64::NEG_INFINITY, f64::max);
        let min = data.iter().copied().fold(f64::INFINITY, f64::min);
        result["rms"] = json!(rms);
        result["peakToPeak"] = json!(max - min);
        result["mean"] = json!(mean);
        if n >= 32 {
            let bins = spectrum(data, mean);
            let peak = (1..bins.len())
                .max_by(|&i, &j| bins[i].total_cmp(&bins[j]))
                .unwrap();
            let step = rate / n as f64;
            // 少于两个周期的缓慢变化难以与趋势分离。直流、无信号和近直流不显示伪造主频。
            if max > min && peak >= 2 && bins[peak] > rms * 1e-12 {
                let mut k = peak as f64;
                if peak + 1 < bins.len() {
                    let [a, b, c] =
                        [peak - 1, peak, peak + 1].map(|i| bins[i].max(f64::MIN_POSITIVE).ln());
                    let d = a - 2. * b + c;
                    if d.abs() > 1e-12 {
                        k += (0.5 * (a - c) / d).clamp(-0.5, 0.5)
                    }
                }
                result["frequency"] = json!(k * step);
                result["periodMs"] = json!(1000. / (k * step));
            }
            result["resolution"] = json!(step);
            result["spectrum"] = json!(bins);
        }
    }
    if let Some(points) = generated {
        result["signal"] = json!(points)
    }
    Ok(result)
}

#[derive(Default)]
struct Direction {
    total: u64,
    last: Option<u64>,
    bytes: u64,
    ops: u64,
    gaps: u64,
    elapsed: u64,
}
impl Direction {
    fn observe(&mut self, at_us: u64, n: usize) {
        if n == 0 {
            return;
        }
        if let Some(prev) = self.last {
            self.elapsed += at_us.saturating_sub(prev);
            self.gaps += 1;
        }
        self.last = Some(at_us);
        self.ops += 1;
        self.bytes += n as u64;
        self.total += n as u64;
    }
    fn drain(&mut self, seconds: f64) -> (f64, f64, Option<f64>) {
        let gap = (self.gaps > 0).then(|| self.elapsed as f64 / 1000. / self.gaps as f64);
        let result = (self.bytes as f64 / seconds, self.ops as f64 / seconds, gap);
        // 跨刷新周期保留上一个真实时刻，空闲窗口没有间隔样本，不能补零。
        self.bytes = 0;
        self.ops = 0;
        self.gaps = 0;
        self.elapsed = 0;
        result
    }
}
pub struct Traffic {
    rx: Direction,
    tx: Direction,
    previous: u64,
    histogram: [u64; 256],
    bytes: std::collections::VecDeque<u8>,
}
impl Default for Traffic {
    fn default() -> Self {
        Self {
            rx: Direction::default(),
            tx: Direction::default(),
            previous: 0,
            histogram: [0; 256],
            bytes: Default::default(),
        }
    }
}
impl Traffic {
    pub fn input(&mut self, at_us: u64, bytes: &[u8]) {
        self.rx.observe(at_us, bytes.len());
        for &b in bytes {
            self.histogram[b as usize] += 1;
            if self.bytes.len() == 4096 {
                self.bytes.pop_front();
            }
            self.bytes.push_back(b);
        }
    }
    pub fn sent(&mut self, at_us: u64, len: usize) {
        self.tx.observe(at_us, len)
    }
    pub fn drain(&mut self, at_us: u64) -> Value {
        let seconds = at_us.saturating_sub(self.previous).max(1) as f64 / 1e6;
        self.previous = at_us;
        let (rx, rx_ops, rx_gap) = self.rx.drain(seconds);
        let (tx, tx_ops, tx_gap) = self.tx.drain(seconds);
        let idle = self.rx.last.map(|t| at_us.saturating_sub(t) as f64 / 1000.);
        json!({"atMs":at_us as f64/1000.,"rxBytes":self.rx.total,"txBytes":self.tx.total,
            "rxPerSec":rx,"txPerSec":tx,"rxOps":rx_ops,"txOps":tx_ops,
            "rxReadHz":rx_gap.filter(|ms| *ms>0.).map(|ms|1000./ms),
            "rxGapMs":rx_gap,"txGapMs":tx_gap,"idleMs":idle,"histogram":self.histogram.as_slice(),
            "bytes":std::mem::take(&mut self.bytes)})
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn traffic_counts_confirmed_blocks_and_gaps_across_windows() {
        let mut traffic = Traffic::default();
        traffic.input(10_000, &[0, 255, 255]);
        traffic.sent(11_000, 2);
        let first = traffic.drain(200_000);
        assert_eq!(first["rxBytes"], 3);
        assert_eq!(first["txBytes"], 2);
        assert_eq!(first["rxPerSec"], 15.);
        assert_eq!(first["rxOps"], 5.);
        assert!(first["rxGapMs"].is_null());
        assert!(first["rxReadHz"].is_null());
        traffic.input(211_000, &[255]);
        let second = traffic.drain(400_000);
        assert_eq!(second["rxGapMs"], 201.);
        assert_eq!(second["rxReadHz"], 1000. / 201.);
        assert_eq!(second["histogram"][255], 3);
        assert_eq!(second["histogram"][0], 1);
        assert_eq!(second["txPerSec"], 0.);
        assert_eq!(second["bytes"], json!([255]));
        let idle = traffic.drain(600_000);
        assert!(idle["rxGapMs"].is_null());
        assert_eq!(idle["rxPerSec"], 0.);
        assert_eq!(idle["idleMs"], 389.);
        assert_eq!(idle["rxBytes"], 4);
        assert!(idle["rxReadHz"].is_null());
        traffic.input(211_000, &[1]);
        assert!(traffic.drain(700_000)["rxReadHz"].is_null());
    }
    fn sine(frequency: f64) -> Signal {
        Signal {
            shape: "sine".into(),
            frequency,
            amplitude: 2.,
            duty: 50.,
            phase: 0.2,
        }
    }
    #[test]
    fn calibrated_spectrum_rejects_dc_aliasing_and_too_few_samples() {
        let src = sine(125.);
        let out = analyze(&[], 4096., Some(src)).unwrap();
        assert!((out["frequency"].as_f64().unwrap() - 125.).abs() < 0.1);
        assert!((out["periodMs"].as_f64().unwrap() - 8.).abs() < 0.01);
        assert!((out["rms"].as_f64().unwrap() - 2f64.sqrt()).abs() < 0.01);
        assert!((out["peakToPeak"].as_f64().unwrap() - 4.).abs() < 0.01);
        assert!((out["spectrum"][125].as_f64().unwrap() - 2.).abs() < 0.01);
        assert!(analyze(&[12.; 1024], 4096., None).unwrap()["frequency"].is_null());
        assert!(analyze(&[12.; 31], 4096., None).unwrap()["frequency"].is_null());
        assert!(analyze(&[], 1024., Some(sine(512.))).is_err());
        assert!(analyze(&[], 0., None).is_err());
    }
    #[test]
    fn spectrum_uses_latest_power_of_two_and_ignores_dc() {
        let input: Vec<_> = (0..1500)
            .map(|i| 200. + 3. * (TAU * 80.3 * i as f64 / 1024.).sin())
            .collect();
        let out = analyze(&input, 1024., None).unwrap();
        assert_eq!(out["n"], 1024);
        assert!((out["frequency"].as_f64().unwrap() - 80.3).abs() < 0.1);
    }
}
