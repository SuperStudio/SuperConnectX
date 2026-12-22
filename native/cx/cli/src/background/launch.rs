//! 启动独立后台所有者进程并等待其输出会话信息。
use super::server::serve;
use crate::{args::PortArgs, output, problem};
use anyhow::Result;
use serde_json::{json, Value};
use std::{
    io::{self, BufRead, BufReader, Write},
    path::PathBuf,
    process::{Command, Stdio},
};

const CHILD: &str = "SCX_CX_OWNER";

pub fn launch(root: Option<PathBuf>, args: PortArgs, json: bool) -> Result<u8> {
    if std::env::var_os(CHILD).is_some() {
        // 子进程将启动错误写入 stdout，父进程据此映射退出码。
        if let Err(e) = serve(root, args) {
            let _ = writeln!(
                io::stdout(),
                "{}",
                json!({"error":e.to_string(),"status":e.downcast_ref::<crate::Code>().map_or(1,|c|c.0)})
            );
        }
        return Ok(0);
    }
    let mut cmd = Command::new(std::env::current_exe()?);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        // CREATE_NO_WINDOW 和 CREATE_NEW_PROCESS_GROUP，避免从启动终端继承 Ctrl+C。
        cmd.creation_flags(0x08000200);
    }
    let mut child = cmd
        .args(std::env::args_os().skip(1))
        .env(CHILD, "1")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()?;
    let mut line = String::new();
    BufReader::new(child.stdout.take().unwrap()).read_line(&mut line)?;
    let info: Value = serde_json::from_str(&line)?;
    if let Some(message) = info["error"].as_str() {
        let _ = child.wait();
        return Err(problem(info["status"].as_u64().unwrap_or(1) as u8, message));
    }
    output(json, info.clone(), info["id"].as_str().unwrap_or_default())?;
    Ok(0)
}
