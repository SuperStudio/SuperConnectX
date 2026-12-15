//! 仅绑定本机的 MCP Streamable HTTP 服务。固定令牌只交给系统凭据库，客户端会话和请求回执只存内存。
//! 桌面工作区负责定位实际标签，Rust 负责认证、权限上限、回执和传输资源的生命周期。
use crate::{err, is_smoke, measure_idle, profiles};
use http_body_util::{BodyExt, Full, Limited};
use hyper::{
    body::{Bytes, Incoming},
    server::conn::http1,
    service::service_fn,
    Request, Response,
};
use hyper_util::rt::TokioIo;
use serde::{Deserialize, Serialize};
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
use tauri::{ipc::Channel, AppHandle, State};
use tokio::{
    net::TcpListener,
    sync::{oneshot, Semaphore},
    time::timeout,
};

type Result<T> = std::result::Result<T, String>;
type Reply = Response<Full<Bytes>>;
const MAX_BODY: usize = 1024 * 1024;
const MAX_CLIENTS: usize = 16;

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
    port: u16,
    access_mode: Access,
    #[serde(default = "refresh_default")]
    refresh_token_on_restart: bool,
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
    fn allowed(&self, tool: &str) -> bool {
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

struct Pending {
    client: String,
    reply: oneshot::Sender<Value>,
}
struct Server {
    token: String,
    channel: Channel<Value>,
    clients: HashMap<String, Instant>,
    requests: HashMap<String, Pending>,
    worker: tokio::task::JoinHandle<()>,
    audit: PathBuf,
}
impl Drop for Server {
    fn drop(&mut self) {
        self.worker.abort();
    }
}
#[derive(Default)]
struct Runtime {
    settings: Settings,
    loaded: bool,
    server: Option<Server>,
}
#[derive(Default, Clone)]
pub struct Host(Arc<Mutex<Runtime>>);

impl Host {
    pub fn export_allowed(&self) -> bool {
        self.0.lock().is_ok_and(|state| {
            state.server.is_some() && state.settings.allowed("session_upload_file")
        })
    }
}

pub(crate) fn random_id() -> Result<String> {
    let mut data = [0u8; 32];
    getrandom::fill(&mut data).map_err(err)?;
    Ok(data.iter().map(|n| format!("{n:02x}")).collect())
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

async fn handle(host: Host, port: u16, req: Request<Incoming>) -> Reply {
    let (parts, body) = {
        let Ok(state) = host.0.lock() else {
            return failure(503, "Unavailable");
        };
        let Some(server) = &state.server else {
            return failure(503, "Disabled");
        };
        if state.settings.port != port || !authorized(req.headers(), server) {
            return failure(401, "Unauthorized");
        }
        if req.uri() != "/mcp" {
            return failure(404, "Not found");
        }
        let headers = req.headers();
        let authority = headers
            .get("host")
            .and_then(|s| s.to_str().ok())
            .unwrap_or_default();
        if headers.contains_key("origin")
            || (authority != format!("127.0.0.1:{port}")
                && authority != format!("localhost:{port}"))
        {
            return failure(403, "Invalid origin or host");
        }
        if !matches!(req.method().as_str(), "POST" | "DELETE") {
            let mut r = failure(405, "Use POST or DELETE");
            r.headers_mut()
                .insert("allow", "POST, DELETE".parse().unwrap());
            return r;
        }
        req.into_parts()
    };
    let client = parts
        .headers
        .get("mcp-session-id")
        .and_then(|v| v.to_str().ok())
        .unwrap_or_default();
    let delete = parts.method == "DELETE";
    let packet: Value = if delete {
        Value::Null
    } else {
        let Ok(Ok(bytes)) = timeout(
            Duration::from_secs(5),
            Limited::new(body, MAX_BODY).collect(),
        )
        .await
        else {
            return failure(413, "Invalid body");
        };
        match serde_json::from_slice(&bytes.to_bytes()) {
            Ok(value) => value,
            Err(_) => return failure(400, "Invalid JSON"),
        }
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
        s.clients
            .retain(|_, at| at.elapsed() < Duration::from_secs(1800));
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
        if s.requests.len() >= 16 {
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
        if s.channel
            .send(json!({"request":key,"client":client,"method":method,"params":packet["params"]}))
            .is_err()
        {
            s.requests.remove(&key);
            return failure(503, "Workspace unavailable");
        }
        (rx, s.audit.clone())
    };
    let result = timeout(Duration::from_secs(125), rx).await;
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

async fn listen(listener: TcpListener, host: Host, port: u16) {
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

#[tauri::command]
pub fn mcp_reply(host: State<'_, Host>, request: String, result: Option<Value>) -> Result<bool> {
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

fn refresh_default() -> bool {
    true
}
fn fixed_token(entry: &keyring::Entry, rotate: bool) -> Result<String> {
    if !rotate {
        match entry.get_password() {
            Ok(token) if !token.is_empty() => return Ok(token),
            Ok(_) | Err(keyring::Error::NoEntry) => {}
            Err(e) => return Err(format!("无法读取系统凭据库：{e}")),
        }
    }
    let token = random_id()?;
    entry
        .set_password(&token)
        .map_err(|e| format!("无法保存到系统凭据库：{e}"))?;
    Ok(token)
}

#[test]
fn fixed_credential_rotates_without_serializing_secret() {
    let entry =
        keyring::Entry::new_with_credential(Box::new(keyring::mock::MockCredential::default()));
    let token = fixed_token(&entry, false).unwrap();
    assert_eq!(token, fixed_token(&entry, false).unwrap());
    assert_ne!(token, fixed_token(&entry, true).unwrap());
    let settings: Settings =
        serde_json::from_str(r#"{"enabled":true,"accessMode":"full","port":32180}"#).unwrap();
    assert!(settings.refresh_token_on_restart && !settings.allowed("session_upload_file"));
    assert!(!serde_json::to_string(&settings).unwrap().contains(&token));
}

#[tauri::command]
pub async fn mcp_config(
    app: AppHandle,
    host: State<'_, Host>,
    settings: Option<Settings>,
    rotate: Option<bool>,
    channel: Channel<Value>,
) -> Result<Value> {
    if measure_idle() {
        return Err("资源测量期间禁用 MCP".into());
    }
    let host = host.inner().clone();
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
            let listener = if next.port != state.settings.port || state.server.is_none() {
                let socket = std::net::TcpListener::bind(("127.0.0.1", next.port)).map_err(err)?;
                next.port = socket.local_addr().map_err(err)?.port();
                socket.set_nonblocking(true).map_err(err)?;
                Some(TcpListener::from_std(socket).map_err(err)?)
            } else {
                None
            };
            let token = if is_smoke() {
                random_id()?
            } else {
                let forced = rotate.unwrap_or(false);
                let external = std::env::var("SCX_MCP_TOKEN")
                    .ok()
                    .filter(|v| !v.is_empty());
                if let Some(value) = external {
                    if forced {
                        return Err("令牌由 SCX_MCP_TOKEN 管理，请更改环境变量并重启".into());
                    }
                    if !value.bytes().all(|b| b.is_ascii_graphic()) {
                        return Err("SCX_MCP_TOKEN 包含无效字符".into());
                    }
                    value
                } else if next.refresh_token_on_restart {
                    random_id()?
                } else {
                    let entry =
                        keyring::Entry::new(&app.config().identifier, "MCP").map_err(err)?;
                    fixed_token(&entry, forced || state.settings.refresh_token_on_restart)?
                }
            };
            if !is_smoke() && next != state.settings {
                profiles::save(&path, &next)?;
            }
            if let Some(listener) = listener {
                let worker = tokio::spawn(listen(listener, host.clone(), next.port));
                state.server = Some(Server {
                    token,
                    channel,
                    clients: HashMap::new(),
                    requests: HashMap::new(),
                    worker,
                    audit: dir.join("mcp-audit.jsonl"),
                });
            } else if let Some(s) = &mut state.server {
                s.token = token;
                s.channel = channel;
                s.clients.clear();
                s.requests.clear();
            }
        } else {
            if !is_smoke() {
                profiles::save(&path, &next)?;
            }
            state.server = None;
        }
        state.settings = next;
    }
    let enabled = state.server.is_some();
    Ok(json!({"settings":state.settings,"enabled":enabled,
        "endpoint":enabled.then(||format!("http://127.0.0.1:{}/mcp",state.settings.port)),
        "token":state.server.as_ref().map(|s|&s.token)}))
}

#[tauri::command]
pub async fn import_template(app: AppHandle) -> Result<Option<Value>> {
    use tauri_plugin_dialog::DialogExt;
    if is_smoke() || measure_idle() {
        return Ok(None);
    }
    tauri::async_runtime::spawn_blocking(move || {
        let Some(file) = app
            .dialog()
            .file()
            .add_filter("MCP JSON", &["json"])
            .blocking_pick_file()
        else {
            return Ok(None);
        };
        let reader = fs::File::open(file.into_path().map_err(err)?).map_err(err)?;
        serde_json::from_slice(&profiles::bounded(reader)?)
            .map(Some)
            .map_err(err)
    })
    .await
    .map_err(err)?
}

// 隐藏测试只把一次性地址和令牌交给创建临时目录的父进程，不在构建日志或测试报告输出。
#[tauri::command]
pub async fn mcp_lab(app: AppHandle, host: State<'_, Host>, phase: String) -> Result<()> {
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
        json!({"port":state.settings.port,"token":server.token})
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

#[derive(Deserialize)]
pub struct Rule {
    id: String,
    summary: String,
    pattern: String,
    level: String,
}

#[tauri::command]
pub async fn mcp_analyze(lines: Vec<String>, rules: Vec<Rule>) -> Result<(Vec<Value>, bool)> {
    if rules.len() > 200
        || lines.len() > 10000
        || lines.iter().map(String::len).sum::<usize>() > 1024 * 1024
    {
        return Err("模板或日志超出限制".into());
    }
    tauri::async_runtime::spawn_blocking(move||{
        let mut out=vec![];
        let mut remaining=1024*1024;
        for r in rules {
            let re=regex::RegexBuilder::new(&r.pattern).size_limit(1024*1024).build().map_err(err)?;
            for (i,line) in lines.iter().enumerate().filter(|(_,s)|re.is_match(s)) {
                let size=line.len()+r.summary.len()+r.id.len()+128;
                if size>remaining || out.len()>=2000 { return Ok((out,true)); }
                remaining-=size;
                out.push(json!({"eventId":r.id,"level":r.level,"summary":r.summary,"lineNumber":i+1,"text":line}));
            }
        }
        Ok((out,false))
    }).await.map_err(err)?
}

// 只安装编译时内置的文档。现有的用户自定义技能不能被覆盖。
fn skill_files() -> [(&'static str, &'static str); 5] {
    [
        (
            "SKILL.md",
            include_str!("../../../resources/mcp/skill/SKILL.md"),
        ),
        (
            "INSTALL.md",
            include_str!("../../../resources/mcp/skill/INSTALL.md"),
        ),
        (
            "agents/openai.yaml",
            include_str!("../../../resources/mcp/skill/agents/openai.yaml"),
        ),
        (
            "references/tools.md",
            include_str!("../../../resources/mcp/skill/references/tools.md"),
        ),
        (
            "references/safety.md",
            include_str!("../../../resources/mcp/skill/references/safety.md"),
        ),
    ]
}

fn skill(home: &std::path::Path, install: bool) -> Result<Vec<Value>> {
    let mut targets = vec![];
    for id in ["agents", "codex"] {
        let base = home.join(format!(".{id}/skills"));
        let path = base.join("superconnectx-mcp");
        if install {
            if path.symlink_metadata().is_ok() {
                if !skill_files().iter().all(|(file, content)| {
                    fs::read_to_string(path.join(file)).is_ok_and(|s| s == *content)
                }) {
                    return Err(format!("已有不同版本的技能，未覆盖 {}", path.display()));
                }
            } else {
                fs::create_dir_all(&base).map_err(err)?;
                let tmp = tempfile::tempdir_in(base).map_err(err)?;
                for (file, content) in skill_files() {
                    let to = tmp.path().join(file);
                    fs::create_dir_all(to.parent().unwrap()).map_err(err)?;
                    fs::write(to, content).map_err(err)?;
                }
                fs::rename(tmp.path(), &path).map_err(err)?;
            }
        }
        targets.push(json!({"id":id,"path":path}));
    }
    Ok(targets)
}

#[tauri::command]
pub async fn mcp_skill(app: AppHandle, install: bool) -> Result<Vec<Value>> {
    use tauri::Manager;
    let home = if is_smoke() || measure_idle() {
        profiles::directory(&app)?
    } else {
        app.path().home_dir().map_err(err)?
    };
    tauri::async_runtime::spawn_blocking(move || skill(&home, install))
        .await
        .map_err(err)?
}

#[test]
fn skill_install_does_not_overwrite_custom_files() {
    let root = tempfile::tempdir().unwrap();
    let targets = skill(root.path(), false).unwrap();
    assert_eq!(targets.len(), 2);
    assert_eq!(std::fs::read_dir(root.path()).unwrap().count(), 0);
    assert_eq!(skill(root.path(), true).unwrap(), targets);
    assert_eq!(skill(root.path(), true).unwrap(), targets);
    let file = root
        .path()
        .join(".agents/skills/superconnectx-mcp/SKILL.md");
    std::fs::write(&file, "自定义").unwrap();
    assert!(skill(root.path(), true).is_err());
    assert_eq!(std::fs::read_to_string(&file).unwrap(), "自定义");
}
