//! 桌面调试台。离线计算、导出和仅在用户订阅后启用的接收队列。
use crate::{err, sessions::instruments};
use scx_core::{automation, diagnostics, instrument, log_template::Template, scope};
use scx_core::{
    bench::{Recording, Rule, Simulator},
    lab,
    serial::Params,
    wire,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{collections::VecDeque, io::Write};
use tauri::Manager;
use tauri_plugin_dialog::DialogExt;
type Result<T> = std::result::Result<T, String>;

#[derive(Serialize)]
struct Sample {
    at: i64,
    tx: bool,
    text: String,
}
#[derive(Default)]
pub(crate) struct Feed {
    rows: VecDeque<Sample>,
    pub(crate) capacity: Option<usize>,
    partial: Vec<u8>,
    skip: bool,
    dropped: u64,
}
impl Feed {
    pub fn with_capacity(capacity: Option<usize>) -> Result<Self> {
        if capacity.is_some_and(|n| !(64..=2048).contains(&n)) {
            return Err("监视队列范围 64–2048 行".into());
        }
        Ok(Self {
            capacity,
            ..Self::default()
        })
    }
    fn push(&mut self, text: String, tx: bool) {
        if self.rows.len() >= self.capacity.unwrap_or(256) {
            self.rows.pop_front();
            self.dropped += 1;
        }
        self.rows.push_back(Sample {
            at: chrono::Utc::now().timestamp_millis(),
            tx,
            text,
        });
    }
    pub fn sent(&mut self, bytes: usize) {
        // 时间线只留发送长度，不复制 SSH/Telnet 输入或原始二进制内容。
        self.push(format!("{bytes} B"), true)
    }
    pub fn receive(&mut self, data: &[u8]) {
        // 先拼完整行再解码。超长行整行丢弃，残余字节不能误触发自动应答。
        for &byte in data {
            if matches!(byte, b'\n' | b'\r') {
                if !self.skip && !self.partial.is_empty() {
                    self.push(String::from_utf8_lossy(&self.partial).into_owned(), false);
                }
                self.partial.clear();
                self.skip = false;
            } else if !self.skip {
                if self.partial.len() >= 4096 {
                    self.skip = true;
                    self.dropped += 1;
                } else {
                    self.partial.push(byte);
                }
            }
        }
    }
    pub fn drain(&mut self) -> Value {
        json!({"rows":std::mem::take(&mut self.rows),"dropped":std::mem::take(&mut self.dropped)})
    }
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Packet {
    pub data: Option<Vec<u8>>,
    pub text: Option<String>,
    #[serde(default)]
    pub keep_reply: bool,
    pub timeout_ms: u64,
    pub delay_ms: u64,
    pub expect: Option<String>,
    pub expect_regex: Option<String>,
    pub fail_on: Vec<String>,
    pub bytes: usize,
}
pub struct Matcher {
    exact: Option<String>,
    regex: Option<regex::Regex>,
    fail: Vec<String>,
}
impl Matcher {
    pub fn check(&self, raw: &str) -> Option<usize> {
        // 仅检查行尾已到的回复，失败优先。同一包中匹配第一条有判定结果的行。
        let mut previous_cr = false;
        for line in raw.split_inclusive(['\r', '\n']) {
            if !line.ends_with(['\r', '\n']) {
                break;
            }
            let text = line.trim_end_matches(['\r', '\n']);
            // CRLF 是一个行尾。单独 LF 形成的空行仍可由 ^$ 命中，与 cx 的 Lines 一致。
            let skip = previous_cr && line == "\n";
            previous_cr = line.ends_with('\r');
            if skip {
                continue;
            }
            if self.fail.iter().any(|f| f == text) {
                return Some(0);
            }
            if self.exact.as_deref() == Some(text)
                || self.regex.as_ref().is_some_and(|re| re.is_match(text))
            {
                return Some(1);
            }
        }
        None
    }
}
impl Packet {
    pub fn matcher(&self) -> Result<Matcher> {
        let regex = self
            .expect_regex
            .as_deref()
            .map(|s| regex::Regex::new(s).map_err(|_| "应答正则表达式无效"))
            .transpose()?;
        Ok(Matcher {
            regex,
            exact: self.expect.clone(),
            fail: self.fail_on.clone(),
        })
    }
}
fn compile(steps: Vec<lab::Step>, variables: Vec<String>, encoding: String) -> Result<Vec<Packet>> {
    let params = Params {
        encoding,
        ..Default::default()
    };
    lab::prepare(steps, &variables, &params, "crlf")?
        .into_iter()
        .map(|prepared| {
            let row = prepared.step;
            let raw = row.hex || row.crc.is_some();
            let packet = Packet {
                keep_reply: false,
                bytes: prepared.bytes.len(),
                data: raw.then_some(prepared.bytes),
                text: if raw {
                    None
                } else {
                    Some(row.send + wire::ending(&prepared.eol)?)
                },
                expect: row.expect,
                expect_regex: row.expect_regex,
                fail_on: row.fail_on,
                delay_ms: row.delay_ms,
                timeout_ms: prepared.timeout_ms,
            };
            packet.matcher()?;
            Ok(packet)
        })
        .collect()
}
#[derive(Deserialize)]
#[serde(
    tag = "action",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum Tool {
    CliSessions {},
    CliRead {
        id: String,
        offset: u64,
    },
    TerminalWindow {
        id: u32,
        op: String,
    },
    Checksum {
        hex: String,
        kind: String,
    },
    Preview {
        text: String,
        encoding: String,
        hex: bool,
    },
    Decode {
        protocol: instrument::Protocol,
        data: Option<Recording>,
        hex: String,
        tx: bool,
    },
    Scope {
        id: u32,
        token: String,
        op: String,
        input: Option<instrument::Input>,
        encoding: String,
    },
    Spectrum {
        samples: Vec<f64>,
        rate: f64,
        signal: Option<scope::Signal>,
    },
    Task {
        id: u32,
        token: String,
        encoding: String,
        job: instruments::Job,
    },
    CancelTask {
        id: u32,
        token: String,
    },
    History {},
    CheckSuite {
        suite: automation::Suite,
        encoding: String,
        sn: String,
        firmware: String,
    },
    CheckLogTemplate {
        template: String,
    },
    Dashboard {
        id: String,
        template: String,
    },
    Diagnostics {
        files: Vec<String>,
        anchor: String,
        context: usize,
        summary: Option<Value>,
        template: Option<String>,
    },
    Simulator {
        op: String,
        rules: Option<Vec<Rule>>,
        port: Option<u16>,
    },
    Recording {
        data: Recording,
        script: bool,
    },
    Prepare {
        steps: Vec<lab::Step>,
        variables: Vec<String>,
        encoding: String,
    },
    Frame {
        hex: String,
        header: String,
        length_at: Option<usize>,
        little: bool,
        crc: Option<String>,
    },
    Modbus {
        address: u8,
        function: u8,
        start: u16,
        count: u16,
        reply: Option<String>,
    },
    Trace {
        files: Vec<String>,
        compare: bool,
        ignore_time: bool,
    },
    Export {
        content: String,
        format: String,
        incident: bool,
    },
}
#[derive(Default)]
pub struct MockHost(std::sync::Mutex<Option<Simulator>>);
impl MockHost {
    fn control(&self, op: String, rules: Option<Vec<Rule>>, port: Option<u16>) -> Result<Value> {
        let mut server = self.0.lock().map_err(err)?;
        match op.as_str() {
            "start" if server.is_none() => {
                *server = Some(Simulator::start(
                    rules.ok_or("缺少规则")?,
                    port.unwrap_or(0),
                )?)
            }
            "start" => return Err("模拟器已启动".into()),
            "stop" => *server = None,
            "status" => {}
            _ => return Err("模拟器操作无效".into()),
        }
        Ok(json!(server.as_ref().map(|s| s.port)))
    }
}
fn export(app: &tauri::AppHandle, content: String, format: &str, incident: bool) -> Result<Value> {
    if content.len() > 32 * 1024 * 1024 || !matches!(format, "json" | "txt" | "csv" | "scx") {
        return Err("导出格式不支持或超过 32 MiB".into());
    }
    let name = format!(
        "scx-{}.{}",
        chrono::Utc::now().format("%Y%m%d-%H%M%S-%f"),
        format
    );
    let path = if incident || crate::is_smoke() {
        let dir = crate::profiles::directory(app)?.join("incidents");
        std::fs::create_dir_all(&dir).map_err(err)?;
        dir.join(name)
    } else {
        let Some(file) = app.dialog().file().set_file_name(name).blocking_save_file() else {
            return Ok(Value::Null);
        };
        file.into_path().map_err(err)?
    };
    let mut options = std::fs::OpenOptions::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options
        .write(true)
        .create_new(true)
        .open(&path)
        .map_err(err)?;
    file.write_all(content.as_bytes()).map_err(err)?;
    file.sync_all().map_err(err)?;
    Ok(json!(path))
}
fn preview(text: &str, encoding: String, hex: bool) -> Result<Value> {
    let bytes = if hex {
        wire::parse_hex(text)?
    } else {
        scx_core::serial::Codec::new(&Params {
            encoding,
            ..Default::default()
        })?
        .encode(text)?
    };
    if bytes.len() > wire::MAX_PACKET {
        return Err("每次最多发送 16 KiB".into());
    }
    let ascii: String = bytes
        .iter()
        .map(|&b| {
            if (32..=126).contains(&b) {
                b as char
            } else {
                '·'
            }
        })
        .collect();
    Ok(json!({"hex":wire::hex(&bytes),"ascii":ascii,"bytes":bytes.len()}))
}
#[tauri::command]
pub async fn lab_tool(app: tauri::AppHandle, request: Tool) -> Result<Value> {
    tauri::async_runtime::spawn_blocking(move || match request {
        Tool::CliSessions {} => {
            let root = crate::profiles::directory(&app)?;
            let dir = scx_core::local::runtime(&root, false).map_err(err)?;
            let rows = scx_core::local::list(&dir).map_err(err)?;
            let background = rows.iter()
                .filter(|row| row["owner"] == "cx")
                .map(|row| json!({"id":row["id"], "target":row["target"], "baud":row["settings"]["baud"]}))
                .collect::<Vec<_>>();
            // 安装包回归提供了专用后台时，发现失败必须报错，不能误走空列表分支。
            if crate::is_smoke() {
                if let Ok(id) = std::env::var("SCX_LAB_CLI") {
                    if !background.iter().any(|row| row["id"] == id) {
                        return Err("未发现测试用 CLI 后台会话".into());
                    }
                }
            }
            let desktop = crate::sessions::sharing::list(&app.state::<crate::sessions::Sessions>())?;
            Ok(json!({"background":background,"desktop":desktop}))
        }
        Tool::CliRead { id, offset } => {
            let dir = scx_core::local::runtime(&crate::profiles::directory(&app)?, false).map_err(err)?;
            scx_core::local::read_background(&dir, &id, offset).map_err(err)
        }
        Tool::TerminalWindow { id, op } => instruments::terminal_window(&app, id, &op),
        Tool::Checksum { hex, kind } => Ok(json!(wire::hex(&scx_core::crc::compute(
            &kind,
            &wire::parse_hex(&hex)?
        )?))),
        Tool::Preview {
            text,
            encoding,
            hex,
        } => preview(&text, encoding, hex),
        Tool::Decode {
            protocol,
            data,
            hex,
            tx,
        } => instrument::decode(protocol, data, &hex, tx),
        Tool::Scope {
            id,
            token,
            op,
            input,
            encoding,
        } => instruments::scope(&app, id, token, op, input, encoding),
        Tool::Spectrum {
            samples,
            rate,
            signal,
        } => scope::analyze(&samples, rate, signal),
        Tool::Task {
            id,
            token,
            encoding,
            job,
        } => instruments::run(&app, id, token, encoding, job),
        Tool::CancelTask { id, token } => instruments::cancel(&app, id, &token),
        Tool::History {} => Ok(json!(automation::history(&crate::profiles::directory(
            &app
        )?)?)),
        Tool::CheckSuite {
            suite,
            encoding,
            sn,
            firmware,
        } => {
            suite.check(
                &Params {
                    encoding,
                    ..Default::default()
                },
                &sn,
                &firmware,
            )?;
            Ok(Value::Null)
        }
        Tool::CheckLogTemplate { template } => Ok(Template::parse(&template)?.check()),
        Tool::Dashboard { id, template } => {
            let t = Template::parse(&template)?;
            if !t.has_metrics(){return Err("请在日志模板中配置 metrics 指标".into());}
            let dir = scx_core::local::runtime(&crate::profiles::directory(&app)?, false).map_err(err)?;
            scx_core::local::dashboard(&dir, &id, &t).map_err(err)
        }
        Tool::Diagnostics {
            files,
            anchor,
            context,
            summary,
            template,
        } => {
            let template = template.as_deref().map(Template::parse).transpose()?;
            let report = diagnostics::analyze_with(&files, &anchor, context, template.as_ref())?;
            if let Some(summary) = summary {
                let name = format!(
                    "diagnosis-{}.zip",
                    chrono::Utc::now().format("%Y%m%d-%H%M%S-%f")
                );
                let path = if crate::is_smoke() {
                    crate::profiles::directory(&app)?.join(name)
                } else {
                    let Some(file) = app.dialog().file().set_file_name(name).blocking_save_file()
                    else {
                        return Ok(Value::Null);
                    };
                    file.into_path().map_err(err)?
                };
                diagnostics::archive(&path, &report, &summary)?;
                Ok(json!(path))
            } else {
                Ok(report)
            }
        }
        Tool::Simulator { op, rules, port } => app.state::<MockHost>().control(op, rules, port),
        Tool::Recording { data, script } => {
            if script {
                serde_json::to_value(data.script()?).map_err(err)
            } else {
                data.validate()?;
                Ok(Value::Null)
            }
        }
        Tool::Prepare {
            steps,
            variables,
            encoding,
        } => serde_json::to_value(compile(steps, variables, encoding)?).map_err(err),
        Tool::Frame {
            hex,
            header,
            length_at,
            little,
            crc,
        } => lab::frame(&hex, &header, length_at, little, crc.as_deref()),
        Tool::Modbus {
            address,
            function,
            start,
            count,
            reply,
        } => lab::modbus(address, function, start, count, reply.as_deref()),
        Tool::Trace {
            files,
            compare,
            ignore_time,
        } => lab::trace(&files, compare, ignore_time),
        Tool::Export {
            content,
            format,
            incident,
        } => export(&app, content, &format, incident),
    })
    .await
    .map_err(err)?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn preview_uses_actual_legacy_encoding_and_raw_hex() {
        assert_eq!(
            preview("中\r\n", "gbk".into(), false).unwrap()["hex"],
            "D6 D0 0D 0A"
        );
        assert_eq!(
            preview("410d0a", "utf8".into(), true).unwrap()["ascii"],
            "A··"
        );
        assert!(preview("G1", "utf8".into(), true).is_err());
    }
    #[test]
    fn mock_host_reports_its_real_port_and_stops_the_listener() {
        use std::{
            io::{Read, Write},
            net::TcpStream,
            time::Duration,
        };
        let host = MockHost::default();
        let rules = serde_json::from_value(json!([{"request":"AT","reply":"OK"}])).unwrap();
        let port = host.control("start".into(), Some(rules), Some(0)).unwrap();
        assert_eq!(host.control("status".into(), None, None).unwrap(), port);
        assert!(host.control("start".into(), None, None).is_err());
        let addr = ("127.0.0.1", port.as_u64().unwrap() as u16);
        let mut socket = TcpStream::connect(addr).unwrap();
        socket
            .set_read_timeout(Some(Duration::from_secs(2)))
            .unwrap();
        socket.write_all(b"AT\r\n").unwrap();
        let mut response = [0; 4];
        socket.read_exact(&mut response).unwrap();
        assert_eq!(&response, b"OK\r\n");
        assert!(host.control("stop".into(), None, None).unwrap().is_null());
        assert!(TcpStream::connect(addr).is_err());
    }

    #[test]
    fn custom_capacity_rejects_bad_ranges_and_resets_loss_after_drain() {
        assert!(Feed::with_capacity(Some(63)).is_err());
        assert!(Feed::with_capacity(Some(2049)).is_err());
        let mut queue = Feed::with_capacity(Some(64)).unwrap();
        for _ in 0..65 {
            queue.sent(1)
        }
        let batch = queue.drain();
        assert_eq!(batch["dropped"], 1);
        assert_eq!(batch["rows"].as_array().unwrap().len(), 64);
        assert_eq!(queue.drain()["dropped"], 0);
    }

    #[test]
    fn monitor_splits_utf8_drops_overflow_and_never_matches_a_fragment() {
        let mut feed = Feed::default();
        feed.receive(&[0xe4]);
        feed.receive(&[0xb8, 0xad, 13, 10]);
        feed.receive(b"HEL");
        assert_eq!(feed.rows.len(), 1);
        assert_eq!(feed.rows[0].text, "中");
        feed.receive(b"LO\n");
        assert_eq!(feed.rows[1].text, "HELLO");
        feed.receive(&vec![65; 5000]);
        feed.receive(b"OK\n");
        assert_eq!(feed.dropped, 1);
        assert_eq!(feed.rows.len(), 2);
        for _ in 0..300 {
            feed.receive(b"1\n");
        }
        assert_eq!(feed.rows.len(), 256);
        assert!(feed.drain()["dropped"].as_u64().unwrap() > 0);
        assert!(feed.rows.is_empty());
    }
    #[test]
    fn script_prechecks_last_step_and_matches_complete_lines() {
        let make = |raw: &str| {
            compile(
                serde_json::from_str(raw).unwrap(),
                vec!["cmd=AT".into()],
                "utf8".into(),
            )
        };
        assert!(make(r#"[{"send":"A"},{"send":"B","expectRegex":"["}]"#).is_err());
        let plan = make(r#"[{"send":"${cmd}","expectRegex":"OK","failOn":["NOT OK"]}]"#).unwrap();
        assert_eq!(plan[0].text.as_deref(), Some("AT\r\n"));
        let check = plan[0].matcher().unwrap();
        assert_eq!(check.check("OK"), None);
        assert_eq!(check.check("NOT OK\r\nOK\n"), Some(0));
        assert_eq!(check.check("OK\n"), Some(1));
        let empty = make(r#"[{"send":"A","expectRegex":"^$"}]"#).unwrap()[0]
            .matcher()
            .unwrap();
        assert_eq!(empty.check("other\r\n"), None);
        assert_eq!(empty.check("other\r\n\n"), Some(1));
    }
}
