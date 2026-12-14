//! 每个进程只执行一个命令。参数解析前确定输出协议，避免错误混入普通文本。
use serde_json::{json, Value};
use std::io::{self, Write};
use std::sync::OnceLock;
pub static COMMAND: OnceLock<String> = OnceLock::new();
pub fn enabled() -> bool {
    COMMAND.get().is_some()
}
pub fn emit(kind: &str, mut value: Value, status: u8, message: &str) -> io::Result<()> {
    if !value.is_object() {
        value = json!({"items":value});
    }
    value["schemaVersion"] = json!(2);
    value["event"] = json!(kind);
    value["command"] = json!(COMMAND.get());
    value["ok"] = json!(status == 0);
    if status != 0 {
        let code = match status {
            2 if message.starts_with("UNKNOWN_COMMAND") => "UNKNOWN_COMMAND",
            2 => "INVALID_ARGUMENT",
            3 => "TARGET_NOT_FOUND",
            4 => "BUSY_OR_DENIED",
            5 => "TIMEOUT",
            6 => "REPLY_LIMIT",
            7 => "EXPECTATION_FAILED",
            130 => "CANCELLED",
            _ => "RUNTIME_ERROR",
        };
        let state = value["writeState"].as_str().unwrap_or("none");
        let hint = if state == "none" {
            "核对参数、目标和访问权限"
        } else {
            "检查设备状态，勿自动重发"
        };
        value["error"] = json!({"code":code,"message":message,"hint":hint,"exitCode":status,"retryable":false,"writeState":state});
    }
    writeln!(io::stdout().lock(), "{value}")
}
