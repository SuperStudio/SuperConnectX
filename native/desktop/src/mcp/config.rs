//! MCP 设置、访问权限规则与启停/令牌轮换编排。
use super::server::{listen, Host, Server};
use super::token;
use super::Result;
use crate::{err, is_smoke, measure_idle, profiles};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{fs, time::Duration};
use tauri::{ipc::Channel, AppHandle};
use tokio::net::TcpListener;

#[derive(Serialize, Deserialize, Clone, PartialEq)]
#[serde(rename_all = "kebab-case")]
enum Access {
    ReadOnly,
    ReadWrite,
    Full,
}

#[derive(Serialize, Deserialize, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    enabled: bool,
    pub(super) port: u16,
    access_mode: Access,
    #[serde(default = "refresh_default")]
    pub(super) refresh_token_on_restart: bool,
    #[serde(default)]
    allow_export: bool,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            enabled: false,
            port: 32180,
            access_mode: Access::ReadOnly,
            refresh_token_on_restart: true,
            allow_export: false,
        }
    }
}

impl Settings {
    // 权限表是 MCP 工具的最后一道防线：只读不放开写会话，文件上传同时要求 Full 与 allow_export。
    pub(super) fn allowed(&self, tool: &str) -> bool {
        match tool {
            "serial_list_ports" | "session_list" | "session_read" | "template_list"
            | "template_get" | "log_tail" | "log_search" | "log_analyze" | "log_summarize"
            | "log_find_anomalies" | "log_compare" => true,
            "session_start_port"
            | "session_start_saved"
            | "session_acquire_write_lease"
            | "session_release_write_lease"
            | "session_send"
            | "session_send_and_wait"
            | "session_run_template_command" => self.access_mode != Access::ReadOnly,
            "session_upload_file" => self.access_mode == Access::Full && self.allow_export,
            "session_stop" => self.access_mode == Access::Full,
            _ => false,
        }
    }
}

fn refresh_default() -> bool {
    true
}

pub(super) fn configure(
    app: AppHandle,
    host: Host,
    settings: Option<Settings>,
    rotate: Option<bool>,
    channel: Channel<Value>,
) -> Result<Value> {
    if measure_idle() {
        return Err("资源测量期间禁用 MCP".into());
    }
    let dir = profiles::directory(&app)?;
    let path = dir.join("mcp.json");
    let mut state = host.0.lock().map_err(err)?;
    if !state.loaded {
        if path.exists() {
            state.settings =
                serde_json::from_slice(&profiles::bounded(fs::File::open(&path).map_err(err)?)?)
                    .map_err(err)?;
        }
        // 首次查询状态 → WebView 注册工具通道 → 监听回环地址。临时端口不改写原启动设置。
        if let Some(port) = crate::startup::options().port {
            state.settings.enabled = true;
            state.settings.port = port;
        }
        state.loaded = true;
    }
    if let Some(mut next) = settings {
        if next.port < 1024 && !(is_smoke() && next.port == 0) {
            return Err("MCP 端口应为 1024 至 65535".into());
        }
        if next.enabled {
            // 端口变化或尚无服务时才重新绑定；同端口重配复用原监听任务，避免瞬时断开或端口漂移。
            let listener = if next.port != state.settings.port || state.server.is_none() {
                let socket = std::net::TcpListener::bind(("127.0.0.1", next.port)).map_err(err)?;
                next.port = socket.local_addr().map_err(err)?.port();
                socket.set_nonblocking(true).map_err(err)?;
                Some(TcpListener::from_std(socket).map_err(err)?)
            } else {
                None
            };
            let token = if is_smoke() {
                token::random_id()?
            } else {
                token::resolve(
                    &app,
                    state.settings.refresh_token_on_restart,
                    next.refresh_token_on_restart,
                    rotate.unwrap_or(false),
                )?
            };
            if !is_smoke() && next != state.settings {
                profiles::save(&path, &next)?;
            }
            if let Some(listener) = listener {
                let worker = tokio::spawn(listen(listener, host.clone(), next.port));
                state.server = Some(Server::new(
                    token,
                    channel,
                    worker,
                    dir.join("mcp-audit.jsonl"),
                ));
            } else if let Some(s) = &mut state.server {
                s.reconfigure(token, channel);
            }
        } else {
            if !is_smoke() {
                profiles::save(&path, &next)?;
            }
            // 置空触发 Server::drop，中止监听循环并释放端口。
            state.server = None;
        }
        state.settings = next;
    }
    let enabled = state.server.is_some();
    Ok(json!({
        "settings": state.settings,
        "enabled": enabled,
        "endpoint": enabled.then(|| format!("http://127.0.0.1:{}/mcp", state.settings.port)),
        "token": state.server.as_ref().map(|s| s.token()),
    }))
}

// 隐藏测试只把一次性地址和令牌交给创建临时目录的父进程，不在构建日志或测试报告输出。
pub(super) async fn lab(app: AppHandle, host: Host, phase: String) -> Result<()> {
    if !is_smoke()
        || !matches!(
            phase.as_str(),
            "read" | "write" | "rotate" | "full" | "upload"
        )
    {
        return Err("仅允许隐藏测试".into());
    }
    let dir = profiles::directory(&app)?;
    let config = {
        let state = host.0.lock().map_err(err)?;
        let server = state.server.as_ref().ok_or("服务未启动")?;
        json!({"port": state.settings.port, "token": server.token()})
    };
    profiles::save(&dir.join(format!("lab-{phase}.json")), &config)?;
    for _ in 0..300 {
        if dir.join(format!("lab-{phase}.ok")).exists() {
            return Ok(());
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    Err("未收到 MCP 客户端回执".into())
}
