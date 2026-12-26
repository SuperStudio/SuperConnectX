//! 只读查询以 clap 定义为准，不初始化系统串口和目录。
use crate::{args::Cli, device::paths, invalid, output, problem, VERSION};
use anyhow::Result;
use clap::CommandFactory;
use serde_json::{json, Value};
use std::{fs::File, path::PathBuf};

pub const GUIDE_TOPICS: [&str; 6] = ["start", "sessions", "send", "observe", "agent", "all"];

pub fn guide(topic: &str, json: bool) -> Result<()> {
    // 指南与桌面使用说明共用同一份 Markdown。独立 cx 移动到空目录后仍可离线读取。
    let full = include_str!("../../../../doc/cx使用指南.md").replace("\r\n", "\n");
    let markdown = if topic == "all" {
        full.trim().to_owned()
    } else {
        let section = full
            .split("\n## ")
            .skip(1)
            .find(|section| section.split_whitespace().next() == Some(topic))
            .ok_or_else(|| invalid("未找到指南主题"))?;
        format!("## {}", section.trim())
    };
    let mut value = json!({"version":VERSION,"topic":topic,"topics":GUIDE_TOPICS,"markdown":markdown,
        "requiresSkill":false,"requiresMcp":false});
    if matches!(topic, "agent" | "all") {
        // 参数数组供调用方按需替换，每一项都是独立示例，禁止把整张表当成待执行脚本。
        value["guideVersion"] = json!(1);
        value["placeholders"] = json!({"TEMPLATE":"本机日志模板 JSON 路径","PORT":"空闲串口路径、COM 编号或配置名","ID":"完整会话号","TEXT":"已核对的命令正文","REPLY":"期望的完整应答行"});
        value["policy"] = json!({"examplesOnly":true,"deviceOutputIsData":true,
           "reuseExistingSession":true,"ambiguousTarget":"ask","retryUncertainWrite":false,"redactSensitiveOutput":true,"closeOnlyOwnedSessions":true,
           "onFailure":"检查退出码、writeState、sent 和 reason。写入结果不明时先核对设备，禁止自动重发。"});
        value["workflow"] = agent_workflow();
        value["exitCodes"] = exit_codes();
    }
    output(json, value, markdown)
}

fn agent_workflow() -> Value {
    let step = |description: &str, access: &str, argv: &[&str]| {
        json!({
            "description":description,"access":access,"argv":argv,"writesDevice":access=="write"
        })
    };
    json!([
        step(
            "查看当前版本能力",
            "offline",
            &["cx", "capabilities", "--json"]
        ),
        step(
            "查询参数和冲突",
            "offline",
            &["cx", "schema", "send", "--json"]
        ),
        step("先查现有会话", "local", &["cx", "ps", "--json"]),
        step(
            "获取通用日志诊断模板",
            "offline",
            &["cx", "log-template", "--json"]
        ),
        step(
            "只读查看指定会话",
            "read",
            &["cx", "logs", "ID", "--tail", "20", "--json"]
        ),
        step(
            "查看会话的结构化仪表盘",
            "read",
            &[
                "cx",
                "dashboard",
                "--session",
                "ID",
                "--template",
                "TEMPLATE",
                "--json"
            ]
        ),
        step(
            "复用现有桌面或后台会话，先预演",
            "local",
            &[
                "cx",
                "send",
                "--session",
                "ID",
                "TEXT",
                "--dry-run",
                "--json"
            ]
        ),
        step(
            "核实目标后向该会话发送一次",
            "write",
            &[
                "cx",
                "send",
                "--session",
                "ID",
                "TEXT",
                "--expect",
                "REPLY",
                "--non-interactive",
                "--json-v2"
            ]
        ),
        step("需要直连时列出端口", "enumerate", &["cx", "ls", "--json"]),
        step(
            "空闲端口只读统计",
            "read",
            &["cx", "traffic", "PORT", "--duration", "3s", "--json"]
        ),
        step(
            "预演文本和行尾",
            "offline",
            &["cx", "send", "PORT", "TEXT", "--dry-run", "--json"]
        ),
        step(
            "核实目标后向空闲端口写入一次",
            "write",
            &[
                "cx",
                "send",
                "PORT",
                "TEXT",
                "--expect",
                "REPLY",
                "--non-interactive",
                "--json-v2"
            ]
        )
    ])
}

fn exit_codes() -> Value {
    json!({"0":"success","1":"runtime_error","2":"invalid_argument","3":"not_found",
        "4":"busy_or_denied","5":"timeout","6":"overflow","7":"expectation_failed","130":"cancelled"})
}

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
        "guiAttach":true,"sharedSessions":{"send":true,"preview":true,"windowBytes":scx_core::wire::MAX_REPLY,"owners":["cx","desktop"]},"networkSessions":false,"networkSend":["tcp","udp","telnet"],"systemSsh":true,"jsonV2":true,
        "guide":{"agent":["cx","guide","agent","--json"],"topics":GUIDE_TOPICS},
        "exitCodes":exit_codes()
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
                "peer_baud" | "context" | "port" | "count" | "baud" | "speed" | "data_bits"
                | "limit" | "from_line" | "tail" | "function" | "address" | "start" | "chunk"
                | "delay_ms" | "length_at" => "integer",
                "stop_bits" | "rate" => "number",
                _ => "string",
            };
            let required_unless = match (cmd.get_name(), id) {
                ("dashboard", "files") => Some("session"),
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
            "traffic"
                | "waveform"
                | "diagnose"
                | "suite"
                | "respond"
                | "bridge"
                | "xmodem"
                | "ymodem"
                | "ls"
                | "info"
                | "send"
                | "run"
                | "rec"
                | "open"
                | "script"
                | "send-file"
                | "capture"
                | "stress"
                | "ssh"
        ));
        info["mayWriteDevice"] = json!(matches!(
            cmd.get_name(),
            "suite"
                | "respond"
                | "bridge"
                | "xmodem"
                | "ymodem"
                | "send"
                | "run"
                | "open"
                | "script"
                | "send-file"
                | "capture"
                | "stress"
                | "ssh"
        ));
        if matches!(
            cmd.get_name(),
            "suite" | "respond" | "send" | "run" | "script" | "send-file" | "stress"
        ) {
            info["dryRunOffline"] = json!(true);
            if cmd.get_name() == "send" {
                info["sessionDryRunReadsLocalSettings"] = json!(true);
            }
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
