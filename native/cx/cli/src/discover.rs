//! 只读查询以 clap 定义为准，不初始化系统串口和目录。
use crate::{args::Cli, device::paths, invalid, output, problem, VERSION};
use anyhow::Result;
use clap::CommandFactory;
use serde_json::{json, Value};
use std::{fs::File, path::PathBuf};

pub fn describe(name: Option<String>, json: bool) -> Result<()> {
    let mut def = Cli::command();
    def.build();
    let commands: Vec<_> = def
        .get_subcommands()
        .filter(|c| c.get_name() != "help")
        .map(|c| c.get_name())
        .collect();
    let mut info = json!({
        "version":VERSION,"platform":std::env::consts::OS,"target":env!("CX_TARGET"),
        "commands":commands,"checksums":scx_core::crc::names().chain(["modbus","bcc","lrc","sum8","sum16","sum16-neg"]).collect::<Vec<_>>(),"sessionMode":"direct","backgroundSessions":true,
        "guiAttach":false,"guiMcp":["ls","read","send"],"networkSessions":false,"networkSend":["tcp","udp","telnet"],"systemSsh":true,"jsonV2":true,
        "exitCodes":{
            "0":"success","1":"runtime_error","2":"invalid_argument","3":"not_found",
            "4":"busy_or_denied","5":"timeout","6":"overflow","7":"expectation_failed","130":"cancelled"
        }
    });
    if let Some(name) = name {
        let cmd = def
            .find_subcommand(&name)
            .ok_or_else(|| invalid("未知命令，请先查询 capabilities"))?;
        let mut args = Vec::new();
        for a in cmd.get_arguments().filter(|a| !a.is_hide_set()) {
            let conflicts: Vec<_> = cmd
                .get_arg_conflicts_with(a)
                .iter()
                .map(|c| c.get_id().as_str())
                .collect();
            let choices: Vec<_> = a
                .get_possible_values()
                .iter()
                .map(|v| v.get_name().to_owned())
                .collect();
            let id = a.get_id().as_str();
            let unit = match id {
                "timeout" | "duration" | "every" | "interval" | "report_every" => Some("s"),
                "open_timeout" | "write_timeout" => Some("ms"),
                _ => None,
            };
            let default = a
                .get_default_values()
                .first()
                .map(|s| s.to_string_lossy().into_owned())
                .or_else(|| match id {
                    "every" => Some("100ms".into()),
                    "write_timeout" | "open_timeout" => Some("0ms".into()),
                    _ => None,
                });
            let kind = match id {
                _ if unit.is_some() => "duration",
                _ if !a.get_action().takes_values() => "boolean",
                "dtr" | "rts" => "boolean",
                "port" | "count" | "baud" | "speed" | "data_bits" | "limit" | "from_line"
                | "tail" | "function" | "address" | "start" | "chunk" | "delay_ms"
                | "length_at" => "integer",
                "stop_bits" => "number",
                _ => "string",
            };
            let required_unless = match (cmd.get_name(), id) {
                ("send", "target") => Some("session"),
                ("send", "text") => Some("raw"),
                ("wait", "expect") => Some("expect_regex"),
                _ => None,
            };
            let range = match id {
                "write_timeout" | "open_timeout" => json!({"minMs":0,"maxMs":60000}),
                "duration" if cmd.get_name() == "stress" => json!({"minMs":100,"maxMs":604800000}),
                "interval" => json!({"minMs":100,"maxMs":600000}),
                "report_every" => json!({"minMs":1000,"maxMs":u64::MAX}),
                "duration" | "every" | "timeout" => json!({"minMs":1,"maxMs":u64::MAX}),
                _ => Value::Null,
            };
            args.push(json!({
                "id":id,"name":a.get_long().unwrap_or(id),"type":kind,
                "required":a.is_required_set()&&required_unless.is_none(),"requiredUnless":required_unless,
                "default":default,"unit":unit,"range":range,"choices":choices,"conflicts":conflicts,
                "repeatable":matches!(a.get_action(),clap::ArgAction::Append),
                "help":a.get_help().map(|h|h.to_string())
            }));
        }
        info["name"] = json!(cmd.get_name());
        info["arguments"] = json!(args);
        info["deviceAccess"] = json!(matches!(
            cmd.get_name(),
            "ls" | "info"
                | "send"
                | "run"
                | "rec"
                | "open"
                | "script"
                | "send-file"
                | "capture"
                | "stress"
                | "gui"
                | "ssh"
        ));
        info["mayWriteDevice"] = json!(matches!(
            cmd.get_name(),
            "send" | "run" | "open" | "script" | "send-file" | "capture" | "stress" | "gui" | "ssh"
        ));
        if matches!(
            cmd.get_name(),
            "send" | "run" | "script" | "send-file" | "stress"
        ) {
            info["dryRunOffline"] = json!(true);
        }
    }
    output(json, info.clone(), serde_json::to_string_pretty(&info)?)
}
pub fn profiles(
    root: Option<PathBuf>,
    action: String,
    name: Option<String>,
    json: bool,
) -> Result<()> {
    if (action == "show") != name.is_some() {
        return Err(invalid("用法 cx profile ls 或 cx profile show <名称>"));
    }
    let path = paths(root)?.0.join("profiles.json");
    let rows: Vec<Value> = if path.try_exists()? {
        serde_json::from_slice(&scx_core::storage::bounded(File::open(path)?).map_err(invalid)?)?
    } else {
        vec![]
    };
    let mut results = vec![];
    for row in rows {
        let endpoint = &row["endpoint"];
        if endpoint["kind"] != "serial" {
            continue;
        }
        let label = row["label"]
            .as_str()
            .ok_or_else(|| invalid("连接名称损坏"))?;
        if name.as_ref().is_some_and(|s| s != label) {
            continue;
        }
        let mut item =
            json!({"label":label,"path":endpoint["name"].as_str(),"id":row["id"].as_u64()});
        for key in [
            "baud",
            "encoding",
            "dataBits",
            "stopBits",
            "parity",
            "flowControl",
            "dtr",
            "rts",
        ] {
            let v = &endpoint[key];
            if v.is_boolean() || v.is_number() || v.is_string() {
                item[key] = v.clone();
            }
        }
        results.push(item);
    }
    let result = if name.is_some() {
        if results.len() != 1 {
            return Err(problem(
                3,
                "未找到唯一串口连接，请用 profile ls 核对设备路径",
            ));
        }
        results.remove(0)
    } else {
        Value::Array(results)
    };
    output(json, result.clone(), serde_json::to_string_pretty(&result)?)
}
