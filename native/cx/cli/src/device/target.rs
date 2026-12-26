//! 解析命令目标、合并串口偏好并负责打开设备。
use super::{
    missing,
    paths::paths,
    scan::{scan, system},
};
use crate::{args::PortArgs, invalid, output, problem};
use anyhow::Result;
use scx_core::{
    ports::{self, Port},
    preferences::{self, SerialPreferences},
    serial::{driver::Device, Codec},
};
use serde_json::json;
use std::path::PathBuf;

pub struct Target {
    pub dir: PathBuf,
    pub port: Port,
    pub prefs: SerialPreferences,
    pub source: &'static str,
}
impl Target {
    pub fn resolve(root: Option<PathBuf>, args: &PortArgs, offline: bool) -> Result<Self> {
        let (dir, legacy) = paths(root)?;
        let target = &args.target;
        let id = target.to_ascii_uppercase();
        let number = id.strip_prefix("COM").unwrap_or(&id);
        let numeric = !number.is_empty() && number.bytes().all(|b| b.is_ascii_digit());
        if target == "-" || target.trim().is_empty() {
            return Err(invalid("目标不能为空或 -，标准输入目标仅限 rec"));
        }
        let profile = if numeric || target.starts_with('/') {
            None
        } else {
            preferences::profile(&dir, target).map_err(missing)?
        };
        if profile
            .as_ref()
            .is_some_and(|v| v["name"].as_str().is_none_or(|s| s.trim().is_empty()))
        {
            return Err(missing("串口连接缺少有效路径"));
        }
        let raw = profile
            .as_ref()
            .and_then(|p| p["name"].as_str())
            .unwrap_or(target);
        let mut source = if profile.is_some() {
            "profile"
        } else if numeric {
            "number"
        } else if target.starts_with("/dev/") {
            "path"
        } else {
            "unresolved"
        };
        let path = if offline && numeric {
            let n = number.parse::<usize>().map_err(invalid)?;
            if n == 0 {
                return Err(invalid("COM 编号从 1 开始"));
            }
            let saved = if cfg!(windows) {
                None
            } else {
                ports::cached_path(&dir, n).map_err(invalid)?
            };
            if saved.is_some() {
                source = "cache";
            }
            saved.unwrap_or_else(|| format!("COM{n}"))
        } else {
            raw.into()
        };
        let port = if offline || ports::pty(&path) {
            Port {
                path,
                ..Default::default()
            }
        } else {
            let all = scan(system()?, &dir, &legacy, true);
            #[cfg(target_os = "linux")]
            let path = if path.starts_with("/dev/serial/by-id/") {
                std::fs::canonicalize(path)?.to_string_lossy().into_owned()
            } else {
                path
            };
            all.resolve(&path).map_err(missing)?.clone()
        };
        let rows = preferences::load(&dir).map_err(anyhow::Error::msg)?;
        let mut prefs = port
            .preference_key
            .as_ref()
            .and_then(|key| rows.get(key))
            .or_else(|| rows.get(&port.path))
            .or_else(|| {
                port.path
                    .strip_prefix("/dev/cu.")
                    .and_then(|s| rows.get(&format!("/dev/tty.{s}")))
            })
            .cloned()
            .unwrap_or_default();
        if let Some(profile) = profile {
            let mut merged = serde_json::to_value(prefs)?;
            for (key, value) in profile.as_object().ok_or_else(|| missing("串口配置损坏"))? {
                merged[key] = value.clone()
            }
            prefs = serde_json::from_value(merged).map_err(invalid)?;
        }
        if let Some(baud) = args.baud {
            prefs.baud = baud
        }
        if let Some(e) = &args.eol {
            prefs.auto_newline = e != "none";
            if prefs.auto_newline {
                prefs.line_ending = e.to_ascii_uppercase()
            }
        }
        let p = &mut prefs.params;
        if let Some(s) = &args.encoding {
            p.encoding = s.to_ascii_lowercase()
        }
        if let Some(n) = args.data_bits {
            p.data_bits = n
        }
        if let Some(n) = args.stop_bits {
            p.stop_bits = n
        }
        if let Some(s) = &args.parity {
            p.parity = s.clone()
        }
        if let Some(s) = &args.flow {
            p.flow_control = s.clone()
        }
        if let Some(n) = args.open_timeout {
            p.read_timeout = n
        }
        if let Some(n) = args.write_timeout {
            p.write_timeout = n
        }
        p.dtr = args.dtr.or(p.dtr);
        p.rts = args.rts.or(p.rts);
        if !prefs.valid() || args.rts.is_some() && prefs.params.flow_control == "hardware" {
            return Err(invalid("串口参数无效，硬件流控时不能手动控制 RTS"));
        }
        Ok(Self {
            dir,
            port,
            prefs,
            source,
        })
    }
    pub fn open(&self) -> Result<Device> {
        let path = &self.port.path;
        self.prefs
            .params
            .clone()
            .open(&self.port, self.prefs.baud, &self.dir, || {
                if ports::pty(path) {
                    Ok(vec![self.port.clone()])
                } else {
                    ports::system_ports()
                }
            })
            .map_err(|e| {
                let lower = e.to_ascii_lowercase();
                let code = if e.contains("占用")
                    || [
                        "denied",
                        "busy",
                        "permission",
                        "access is",
                        "exclusive lock",
                    ]
                    .iter()
                    .any(|w| lower.contains(w))
                {
                    4
                } else if e.contains("离线") {
                    3
                } else {
                    1
                };
                problem(code, format!("无法打开 {path}，{e}"))
            })
    }
    pub fn info(&self, json: bool) -> Result<()> {
        output(
            json,
            json!({"device":self.port,"settings":self.prefs}),
            format!(
                "{}\t{}\n{}",
                self.port.display_name.as_deref().unwrap_or(""),
                self.port.path,
                serde_json::to_string_pretty(&self.prefs)?
            ),
        )
    }
    pub fn marker(&self, until: Option<&str>) -> Result<Option<Vec<u8>>> {
        let codec = Codec::new(&self.prefs.params).map_err(invalid)?;
        until
            .map(|s| {
                let v = codec.encode(s).map_err(invalid)?;
                if !(1..=1024).contains(&v.len()) {
                    return Err(invalid("应答结束标志必须为 1 至 1024 字节"));
                }
                Ok(v)
            })
            .transpose()
    }
}
