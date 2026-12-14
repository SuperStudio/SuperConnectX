//! 复用桌面 MCP 鉴权及写租约，令牌只发给固定回环地址，禁止代理和重定向。
use crate::{invalid, output, problem};
use anyhow::{Context, Result};
use reqwest::blocking::{Client, RequestBuilder, Response};
use serde_json::{json, Value};
use std::{io::Read, time::Duration};

struct Desktop {
    client: Client,
    url: String,
    token: String,
    session: String,
    id: u64,
}
impl Desktop {
    fn request(&self, method: reqwest::Method) -> RequestBuilder {
        let req = self
            .client
            .request(method, &self.url)
            .bearer_auth(&self.token);
        if self.session.is_empty() {
            req
        } else {
            req.header("mcp-session-id", &self.session)
        }
    }
    fn post(&self, data: Value) -> Result<Response> {
        let reply = self
            .request(reqwest::Method::POST)
            .header("content-type", "application/json")
            .body(data.to_string())
            .send()?;
        if !reply.status().is_success() {
            return Err(problem(4, format!("桌面 MCP 拒绝请求 {}", reply.status())));
        }
        Ok(reply)
    }
    fn connect(port: u16) -> Result<Self> {
        let token = std::env::var("SCX_MCP_TOKEN")
            .ok()
            .filter(|s| !s.trim().is_empty())
            .ok_or_else(|| problem(4, "请设置 SCX_MCP_TOKEN"))?;
        let mut s = Self {
            client: Client::builder()
                .no_proxy()
                .redirect(reqwest::redirect::Policy::none())
                .timeout(Duration::from_secs(15))
                .build()?,
            url: format!("http://127.0.0.1:{port}/mcp"),
            token,
            session: String::new(),
            id: 1,
        };
        let r=s.post(json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"cx","version":crate::VERSION}}}))?;
        s.session = r
            .headers()
            .get("mcp-session-id")
            .context("桌面未返回会话号")?
            .to_str()?
            .into();
        s.post(json!({"jsonrpc":"2.0","method":"notifications/initialized"}))?;
        Ok(s)
    }
    fn call(&mut self, name: &str, args: Value) -> Result<Value> {
        self.id += 1;
        let r=self.post(json!({"jsonrpc":"2.0","id":self.id,"method":"tools/call","params":{"name":name,"arguments":args}}))?;
        let mut data = Vec::new();
        r.take(4194305).read_to_end(&mut data)?;
        anyhow::ensure!(data.len() <= 4194304, "桌面回复超限");
        let obj: Value = serde_json::from_slice(&data)?;
        if obj["id"] != self.id || obj.get("error").is_some() || obj["result"]["isError"] == true {
            return Err(problem(4, format!("{name} 失败，请核对权限、会话和租约")));
        }
        let mut result: Value = serde_json::from_str(
            obj["result"]["content"][0]["text"]
                .as_str()
                .context("桌面回复格式异常")?,
        )?;
        Ok(result.get_mut("data").context("桌面未返回结果")?.take())
    }
}
impl Drop for Desktop {
    fn drop(&mut self) {
        if !self.session.is_empty() {
            let _ = self
                .request(reqwest::Method::DELETE)
                .timeout(Duration::from_secs(2))
                .send();
        }
    }
}

pub fn run(
    action: String,
    id: Option<String>,
    text: Option<String>,
    port: u16,
    json: bool,
) -> Result<()> {
    if (action == "ls") != id.is_none()
        || (action == "send") != text.is_some()
        || text
            .as_ref()
            .is_some_and(|s| s.is_empty() || s.len() > 16384)
    {
        return Err(invalid("用法 cx gui ls | read ID | send ID TEXT"));
    }
    let mut gui = Desktop::connect(port)?;
    let data = match action.as_str() {
        "ls" => gui.call("session_list", json!({}))?,
        "read" => gui.call("session_read", json!({"sessionId":id}))?,
        _ => {
            let lease = json!({"sessionId":id,"ownerId":format!("cx-{}",std::process::id())});
            let grant = gui.call("session_acquire_write_lease", lease.clone())?;
            if grant["acquired"] == false {
                return Err(problem(4, "写租约被占用"));
            }
            let mut args = lease.clone();
            args["command"] = json!(text);
            let result = gui.call("session_send", args);
            let released = gui.call("session_release_write_lease", lease);
            let reply = result.context("发送状态不确定，请勿自动重发")?;
            anyhow::ensure!(
                released?["released"] == true,
                "已发送，释放租约失败，请勿重发"
            );
            reply
        }
    };
    output(json, data.clone(), serde_json::to_string_pretty(&data)?)
}
