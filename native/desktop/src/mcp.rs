//! 仅绑定本机的 MCP Streamable HTTP 服务。固定令牌只交给系统凭据库，客户端会话和请求回执只存内存。
//! 桌面工作区负责定位实际标签，Rust 负责认证、权限上限、回执和传输资源的生命周期。
//!
//! 模块职责：
//! - config：Settings 权限规则、mcp.json 加载保存、MCP 启停与令牌轮换编排、隐藏测试 lab 入口；
//! - token：随机标识/令牌、环境变量与系统凭据库令牌来源；
//! - server：本机 HTTP/1 服务、鉴权与来源校验、会话表、pending 请求回执状态机、审计与后台任务生命周期；
//! - analyze：日志规则分析与资源上限；template：模板 JSON 导入；skill：内置技能文件安装。
//!
//! 共享状态 Host/Runtime/Server 只在 server 中持有，锁与监听任务生命周期集中管理。
//! 根模块保留 Tauri 命令入口与公开导出，保证 `crate::mcp::...` 路径、签名和注册方式兼容。
use serde_json::Value;
use tauri::{ipc::Channel, AppHandle, State};

mod analyze;
mod config;
mod server;
mod skill;
mod template;
#[cfg(test)]
mod tests;
mod token;

type Result<T> = std::result::Result<T, String>;

pub use analyze::Rule;
pub use config::Settings;
pub use server::Host;
pub(crate) use token::random_id;

#[tauri::command]
pub fn mcp_reply(host: State<'_, Host>, request: String, result: Option<Value>) -> Result<bool> {
    server::reply(host.inner(), request, result)
}

#[tauri::command]
pub async fn mcp_config(
    app: AppHandle,
    host: State<'_, Host>,
    settings: Option<Settings>,
    rotate: Option<bool>,
    channel: Channel<Value>,
) -> Result<Value> {
    config::configure(app, host.inner().clone(), settings, rotate, channel)
}

#[tauri::command]
pub async fn import_template(app: AppHandle) -> Result<Option<Value>> {
    template::import(app).await
}

// 隐藏测试只把一次性地址和令牌交给创建临时目录的父进程，不在构建日志或测试报告输出。
#[tauri::command]
pub async fn mcp_lab(app: AppHandle, host: State<'_, Host>, phase: String) -> Result<()> {
    config::lab(app, host.inner().clone(), phase).await
}

#[tauri::command]
pub async fn mcp_analyze(lines: Vec<String>, rules: Vec<Rule>) -> Result<(Vec<Value>, bool)> {
    analyze::run(lines, rules).await
}

#[tauri::command]
pub async fn mcp_skill(app: AppHandle, install: bool) -> Result<Vec<Value>> {
    skill::command(app, install).await
}
