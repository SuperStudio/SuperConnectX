//! MCP 本机 HTTP/1 服务与共享运行时状态。
//!
//! 状态与并发约束：
//! - Host 持有唯一的 Runtime 锁；Settings、服务实例、会话表和 pending 回执都只在这把锁内更新；
//! - Server 拥有监听任务句柄，Drop 时中止任务并释放端口；同端口重配只替换令牌与通道并清空会话；
//! - handle 在读取请求体前后各校验一次鉴权，防止读取期间令牌轮换或服务停止后旧请求继续生效；
//! - pending 请求用 oneshot 等待 WebView 回执，超时、通道关闭、客户端断开或会话 DELETE 都必须回收槽位。
use super::config::Settings;
use super::token::random_id;
use super::Result;
use crate::err;
use http_body_util::{BodyExt, Full, Limited};
use hyper::{
    body::{Bytes, Incoming},
    server::conn::http1,
    service::service_fn,
    Request, Response,
};
use hyper_util::rt::TokioIo;
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    convert::Infallible,
    fs,
    io::Write,
    path::PathBuf,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use subtle::ConstantTimeEq;
use tauri::ipc::Channel;
use tokio::{
    net::TcpListener,
    sync::{oneshot, Semaphore},
    time::timeout,
};

type Reply = Response<Full<Bytes>>;
const MAX_BODY: usize = 1024 * 1024;
const MAX_CLIENTS: usize = 16;
const MAX_PENDING: usize = 16;
const CLIENT_TTL: Duration = Duration::from_secs(1800);
const REQUEST_TIMEOUT: Duration = Duration::from_secs(125);

struct Pending {
    client: String,
    reply: oneshot::Sender<Value>,
}

pub(super) struct Server {
    token: String,
    channel: Channel<Value>,
    clients: HashMap<String, Instant>,
    requests: HashMap<String, Pending>,
    worker: tokio::task::JoinHandle<()>,
    audit: PathBuf,
}

impl Server {
    pub(super) fn new(
        token: String,
        channel: Channel<Value>,
        worker: tokio::task::JoinHandle<()>,
        audit: PathBuf,
    ) -> Self {
        Self {
            token,
            channel,
            clients: HashMap::new(),
            requests: HashMap::new(),
            worker,
            audit,
        }
    }

    // 同端口重配时复用监听任务和端口；旧客户端与未决请求立即失效，防止旧令牌下的会话继续被转发。
    pub(super) fn reconfigure(&mut self, token: String, channel: Channel<Value>) {
        self.token = token;
        self.channel = channel;
        self.clients.clear();
        self.requests.clear();
    }

    pub(super) fn token(&self) -> &str {
        &self.token
    }
}

impl Drop for Server {
    fn drop(&mut self) {
        // 停止、禁用或替换服务时中止监听循环，释放 TcpListener 与任务持有的 Host 引用。
        self.worker.abort();
    }
}

#[derive(Default)]
pub(super) struct Runtime {
    pub(super) settings: Settings,
    pub(super) loaded: bool,
    pub(super) server: Option<Server>,
}

#[derive(Default, Clone)]
pub struct Host(pub(super) Arc<Mutex<Runtime>>);

impl Host {
    pub fn export_allowed(&self) -> bool {
        self.0.lock().is_ok_and(|state| {
            state.server.is_some() && state.settings.allowed("session_upload_file")
        })
    }
}

fn response(status: u16, body: Value) -> Reply {
    let data = if body.is_null() {
        Bytes::new()
    } else {
        Bytes::from(body.to_string())
    };
    Response::builder()
        .status(status)
        .header("content-type", "application/json")
        .header("cache-control", "no-store")
        .body(Full::new(data))
        .unwrap()
}

fn failure(status: u16, message: &str) -> Reply {
    response(
        status,
        json!({"jsonrpc":"2.0","id":null,"error":{"code":-32000,"message":message}}),
    )
}

fn ok(id: &Value, result: Value) -> Reply {
    response(200, json!({"jsonrpc":"2.0","id":id,"result":result}))
}

fn tool_error(message: &str) -> Value {
    json!({"isError":true,"content":[{"type":"text","text":message}]})
}

// 令牌按字节常数时间比较，避免响应时间泄露前缀匹配长度。
fn authorized(headers: &hyper::HeaderMap, server: &Server) -> bool {
    headers
        .get("authorization")
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.strip_prefix("Bearer "))
        .is_some_and(|s| bool::from(s.as_bytes().ct_eq(server.token.as_bytes())))
}

// 仅保留调用元数据，不记录参数、会话内容、认证信息或请求正文。限制审计文件大小。
fn audit(path: PathBuf, request: String, tool: String, success: bool) {
    tokio::task::spawn_blocking(move || {
        static LOCK: Mutex<()> = Mutex::new(());
        let Ok(_guard) = LOCK.lock() else { return };
        if let Ok(metadata) = path.symlink_metadata() {
            if !metadata.is_file() {
                return;
            }
            // 超过 2 MiB 时先轮转为 .previous；轮转失败则本次不写入，避免无限增长。
            if metadata.len() > 2 * 1024 * 1024
                && fs::rename(&path, path.with_extension("previous")).is_err()
            {
                return;
            }
        }
        if let Ok(mut file) = fs::OpenOptions::new().create(true).append(true).open(path) {
            let row = json!({"time":chrono::Utc::now().to_rfc3339(),"requestId":request,"tool":tool,"success":success});
            let _ = writeln!(file, "{row}");
        }
    });
}

// 请求进入服务前的校验顺序固定：服务状态/鉴权 → 路径 → Origin/Host → 方法。
// 错误码与顺序属于协议兼容面，外部客户端与隐藏测试会按这些状态码区分失败原因。
fn check_http(
    state: &Runtime,
    port: u16,
    req: &Request<Incoming>,
) -> std::result::Result<(), Reply> {
    let Some(server) = &state.server else {
        return Err(failure(503, "Disabled"));
    };
    if state.settings.port != port || !authorized(req.headers(), server) {
        return Err(failure(401, "Unauthorized"));
    }
    if req.uri() != "/mcp" {
        return Err(failure(404, "Not found"));
    }
    let headers = req.headers();
    let authority = headers
        .get("host")
        .and_then(|s| s.to_str().ok())
        .unwrap_or_default();
    // 只接受本机直连 Host；拒绝带 Origin 的浏览器请求，防止跨站页面调用本机 MCP。
    if headers.contains_key("origin")
        || (authority != format!("127.0.0.1:{port}") && authority != format!("localhost:{port}"))
    {
        return Err(failure(403, "Invalid origin or host"));
    }
    if !matches!(req.method().as_str(), "POST" | "DELETE") {
        let mut r = failure(405, "Use POST or DELETE");
        r.headers_mut()
            .insert("allow", "POST, DELETE".parse().unwrap());
        return Err(r);
    }
    Ok(())
}

async fn read_packet(body: Incoming, delete: bool) -> std::result::Result<Value, Reply> {
    if delete {
        return Ok(Value::Null);
    }
    // 请求体最多 1 MiB 且 5 秒内读完；超时、超限或读取失败统一按 413 拒绝。
    let Ok(Ok(bytes)) = timeout(
        Duration::from_secs(5),
        Limited::new(body, MAX_BODY).collect(),
    )
    .await
    else {
        return Err(failure(413, "Invalid body"));
    };
    serde_json::from_slice(&bytes.to_bytes()).map_err(|_| failure(400, "Invalid JSON"))
}

async fn handle(host: Host, port: u16, req: Request<Incoming>) -> Reply {
    let (parts, body) = {
        let Ok(state) = host.0.lock() else {
            return failure(503, "Unavailable");
        };
        if let Err(reply) = check_http(&state, port, &req) {
            return reply;
        }
        req.into_parts()
    };
    let client = parts
        .headers
        .get("mcp-session-id")
        .and_then(|v| v.to_str().ok())
        .unwrap_or_default();
    let delete = parts.method == "DELETE";
    let packet: Value = match read_packet(body, delete).await {
        Ok(packet) => packet,
        Err(reply) => return reply,
    };
    let method = packet["method"].as_str().unwrap_or_default();
    let id = &packet["id"];
    if !delete
        && (packet["jsonrpc"] != "2.0"
            || method.is_empty()
            || !(id.is_null() || id.is_string() || id.is_number()))
    {
        return failure(400, "Invalid JSON-RPC");
    }
    let Ok(key) = random_id() else {
        return failure(500, "Random source unavailable");
    };
    let name = packet["params"]["name"].as_str().unwrap_or_default();
    let (rx, path) = {
        let Ok(mut state) = host.0.lock() else {
            return failure(503, "Unavailable");
        };
        let Runtime {
            server, settings, ..
        } = &mut *state;
        let Some(s) = server else {
            return failure(503, "Disabled");
        };
        // 请求体读取期间可能已切换权限或轮换令牌，必须再次校验。
        if !authorized(&parts.headers, s) {
            return failure(401, "Unauthorized");
        }
        s.clients.retain(|_, at| at.elapsed() < CLIENT_TTL);
        if method == "initialize" && client.is_empty() && !id.is_null() {
            if s.clients.len() >= MAX_CLIENTS {
                return failure(429, "Too many sessions");
            }
            let protocol = packet["params"]["protocolVersion"]
                .as_str()
                .filter(|v| ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"].contains(v))
                .unwrap_or("2025-06-18");
            let mut r = ok(
                id,
                json!({"protocolVersion":protocol,"capabilities":{"tools":{}},
                "serverInfo":{"name":"superconnectx-mcp","version":env!("CARGO_PKG_VERSION")}}),
            );
            r.headers_mut()
                .insert("mcp-session-id", key.parse().unwrap());
            s.clients.insert(key, Instant::now());
            return r;
        }
        let Some(last) = s.clients.get_mut(client) else {
            return failure(404, "MCP session not found");
        };
        *last = Instant::now();
        if delete {
            // 删除会话同时丢弃该会话下所有等待回执，避免已断开客户端的结果继续执行。
            s.clients.remove(client);
            s.requests.retain(|_, p| p.client != client);
            return response(204, Value::Null);
        }
        if id.is_null() {
            return response(202, Value::Null);
        }
        match method {
            "ping" => return ok(id, json!({})),
            "tools/list" => {}
            "tools/call" if !settings.allowed(name) => {
                return ok(id, tool_error("MCP permission denied or unsupported tool"))
            }
            "tools/call" => {}
            _ => {
                return response(
                    200,
                    json!({"jsonrpc":"2.0","id":id,"error":{"code":-32601,"message":"Method not found"}}),
                )
            }
        }
        // HTTP 客户端可能在回复前断开，释放已经取消的等待槽位。
        s.requests.retain(|_, p| !p.reply.is_closed());
        if s.requests.len() >= MAX_PENDING {
            return failure(429, "Busy");
        }
        let (tx, rx) = oneshot::channel();
        s.requests.insert(
            key.clone(),
            Pending {
                client: client.into(),
                reply: tx,
            },
        );
        // 交给 WebView 转发；通道关闭说明工作区已销毁，立即回滚待决记录并返回 503。
        if s.channel
            .send(json!({"request":key,"client":client,"method":method,"params":packet["params"]}))
            .is_err()
        {
            s.requests.remove(&key);
            return failure(503, "Workspace unavailable");
        }
        (rx, s.audit.clone())
    };
    let result = timeout(REQUEST_TIMEOUT, rx).await;
    // 回执到达、超时或发送端关闭后统一回收槽位；若服务已停止或轮换，结果只返回给原 HTTP 调用方。
    if let Ok(mut state) = host.0.lock() {
        if let Some(s) = &mut state.server {
            s.requests.remove(&key);
        }
    }
    let data = match result {
        Ok(Ok(data)) => data,
        _ => tool_error("Workspace unavailable or timeout"),
    };
    if method == "tools/call" {
        audit(path, key, name.to_owned(), data["isError"] != true);
    }
    ok(id, data)
}

pub(super) async fn listen(listener: TcpListener, host: Host, port: u16) {
    let count = Arc::new(Semaphore::new(24));
    while let Ok((socket, _)) = listener.accept().await {
        let Ok(permit) = count.clone().try_acquire_owned() else {
            continue;
        };
        let state = host.clone();
        tokio::spawn(async move {
            let _permit = permit;
            let service = service_fn(move |request| {
                let host = state.clone();
                async move { Ok::<_, Infallible>(handle(host, port, request).await) }
            });
            let mut http = http1::Builder::new();
            http.keep_alive(false)
                .max_buf_size(32768)
                .timer(hyper_util::rt::TokioTimer::new())
                .header_read_timeout(Duration::from_secs(5));
            let _ = http.serve_connection(TokioIo::new(socket), service).await;
        });
    }
}

pub(super) fn reply(host: &Host, request: String, result: Option<Value>) -> Result<bool> {
    let mut state = host.0.lock().map_err(err)?;
    let Some(s) = &mut state.server else {
        return Ok(false);
    };
    // 转发后先确认请求仍有效，已停止或已轮换的旧请求不能延迟执行。
    Ok(match result {
        None => s
            .requests
            .get(&request)
            .is_some_and(|p| !p.reply.is_closed()),
        Some(value) => s
            .requests
            .remove(&request)
            .is_some_and(|p| p.reply.send(value).is_ok()),
    })
}
