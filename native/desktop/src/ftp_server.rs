//! 共享目录由原生选择器授权。每次启动创建单独的运行时，停止时一并回收数据连接。
use crate::err;
use libunftp::{
    notification::{DataEvent, DataListener, EventMeta, PresenceEvent, PresenceListener},
    options::PassiveHost,
    ServerBuilder,
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, VecDeque},
    io::Write,
    net::TcpStream,
    net::{Ipv4Addr, TcpListener},
    path::PathBuf,
    sync::{
        atomic::{AtomicUsize, Ordering},
        Arc, Mutex,
    },
};
use subtle::ConstantTimeEq;
use tauri::{AppHandle, State};
use tauri_plugin_dialog::DialogExt;
use tokio::sync::oneshot;
use unftp_core::auth::{AuthenticationError, Authenticator, Credentials, Principal};
use unftp_sbe_fs::Filesystem;
type Result<T> = std::result::Result<T, String>;

struct Login {
    user: String,
    password: String,
    logins: Arc<AtomicUsize>,
}
impl std::fmt::Debug for Login {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("FTP login")
    }
}
#[async_trait::async_trait]
impl Authenticator for Login {
    async fn authenticate(
        &self,
        username: &str,
        creds: &Credentials,
    ) -> std::result::Result<Principal, AuthenticationError> {
        if !self.user.is_empty()
            && (self.user != username
                || !bool::from(
                    self.password
                        .as_bytes()
                        .ct_eq(creds.password.as_deref().unwrap_or_default().as_bytes()),
                ))
        {
            return Err(AuthenticationError::BadPassword);
        }
        self.logins.fetch_add(1, Ordering::Relaxed);
        Ok(Principal {
            username: username.to_owned(),
        })
    }
}

#[derive(Debug, Default)]
struct Clients {
    online: BTreeMap<String, TcpStream>,
    events: VecDeque<String>,
}
impl Clients {
    fn record(&mut self, entry: String) {
        if self.events.len() >= 100 {
            self.events.pop_front();
        }
        self.events.push_back(entry.chars().take(512).collect());
    }
    fn send(&mut self, to: &str, message: &str) -> Result<()> {
        if message.is_empty() || message.len() > 510 || message.chars().any(char::is_control) {
            return Err("请输入不超过 510 字节的单行消息".into());
        }
        let mut count = 0;
        let line = format!("{message}\r\n");
        for (id, socket) in &mut self.online {
            if to == "broadcast" || to == id {
                socket.write_all(line.as_bytes()).map_err(err)?;
                count += 1;
            }
        }
        if count == 0 {
            return Err("客户端已离线".into());
        }
        self.record(format!("已发送到 {count} 个客户端"));
        Ok(())
    }
}
#[derive(Debug, Clone)]
struct Observer {
    id: String,
    socket: Arc<TcpStream>,
    clients: Arc<Mutex<Clients>>,
}
impl Observer {
    fn disconnect(&self) {
        if let Ok(mut clients) = self.clients.lock() {
            if clients.online.remove(&self.id).is_some() {
                clients.record(format!("{} 离线", self.id));
            }
        }
    }
}
#[async_trait::async_trait]
impl PresenceListener for Observer {
    async fn receive_presence_event(&self, event: PresenceEvent, _meta: EventMeta) {
        match event {
            PresenceEvent::LoggedIn => {
                if let (Ok(socket), Ok(mut clients)) =
                    (self.socket.try_clone(), self.clients.lock())
                {
                    clients.online.insert(self.id.clone(), socket);
                    clients.record(format!("{} 登录", self.id));
                }
            }
            PresenceEvent::LoggedOut => self.disconnect(),
        }
    }
}
#[async_trait::async_trait]
impl DataListener for Observer {
    async fn receive_data_event(&self, event: DataEvent, _meta: EventMeta) {
        if let Ok(mut clients) = self.clients.lock() {
            clients.record(format!("{} {event:?}", self.id));
        }
    }
}
pub struct Running {
    clients: Arc<Mutex<Clients>>,
    stop: oneshot::Sender<()>,
    thread: std::thread::JoinHandle<Result<()>>,
    address: String,
    logins: Arc<AtomicUsize>,
}
#[derive(Default)]
pub struct Service {
    root: Option<PathBuf>,
    running: Option<Running>,
}
pub type Host = Arc<Mutex<Service>>;
pub fn active(host: &Host) -> bool {
    host.try_lock().map_or(true, |s| s.running.is_some())
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Options {
    #[serde(default)]
    credential: crate::credentials::Policy,
    #[serde(default = "crate::ftp_access::defaults")]
    permissions: Vec<String>,
    bind: Ipv4Addr,
    port: u16,
    user: String,
    password: String,
    passive_host: String,
    anonymous: bool,
}
fn launch(root: PathBuf, options: Options) -> Result<Running> {
    let root = root.canonicalize().map_err(err)?;
    let Options {
        credential: _,
        permissions,
        bind,
        port,
        user,
        password,
        passive_host,
        anonymous,
    } = options;
    if !crate::ftp_access::valid(&permissions) {
        return Err("FTP 权限无效".into());
    }
    if !anonymous && (user.trim().is_empty() || password.is_empty()) {
        return Err("请设置用户名和密码".into());
    }
    if anonymous && !bind.is_loopback() {
        return Err("匿名共享仅允许本机访问".into());
    }
    let passive = if passive_host.is_empty() {
        PassiveHost::FromConnection
    } else {
        PassiveHost::Ip(passive_host.parse().map_err(|_| "被动地址应为 IPv4")?)
    };
    Filesystem::new(&root).map_err(err)?;
    let listener = TcpListener::bind((bind, port)).map_err(err)?;
    listener.set_nonblocking(true).map_err(err)?;
    let address = listener.local_addr().map_err(err)?.to_string();
    let logins = Arc::new(AtomicUsize::default());
    let login = Login {
        user: if anonymous { String::new() } else { user },
        password,
        logins: logins.clone(),
    };
    let (stop, rx) = oneshot::channel();
    let login = Arc::new(login);
    let clients = Arc::new(Mutex::new(Clients::default()));
    let observers = clients.clone();
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .map_err(err)?;
    let thread = std::thread::spawn(move || {
        runtime.block_on(async move {
            let listener = tokio::net::TcpListener::from_std(listener).map_err(err)?;
            let slots = Arc::new(tokio::sync::Semaphore::new(64));
            let mut rx = rx;
            let mut number = 0u64;
            loop {
                let (socket, addr) = tokio::select! {
                    _=&mut rx=>break,
                    accepted=listener.accept()=>accepted.map_err(err)?,
                };
                let Ok(permit) = slots.clone().try_acquire_owned() else {
                    continue;
                };
                // 每个控制连接独立打开目录句柄，登录成功后才允许从工具页向它发送消息。
                if root.canonicalize().ok().as_ref() != Some(&root) {
                    return Err("共享目录已变化".into());
                }
                let storage = Mutex::new(Some(crate::ftp_access::Restricted(
                    Filesystem::new(&root).map_err(err)?,
                    permissions.clone(),
                )));
                let socket = socket.into_std().map_err(err)?;
                number += 1;
                let observer = Observer {
                    id: format!("{number} · {addr}"),
                    socket: Arc::new(socket.try_clone().map_err(err)?),
                    clients: observers.clone(),
                };
                let stream = tokio::net::TcpStream::from_std(socket).map_err(err)?;
                // service 只处理一个控制连接，因此该存储工厂只会被调用一次。
                let server = ServerBuilder::with_authenticator(
                    Box::new(move || {
                        storage
                            .lock()
                            .unwrap()
                            .take()
                            .expect("每个连接独占一个目录句柄")
                    }),
                    login.clone(),
                )
                .notify_data(observer.clone())
                .notify_presence(observer.clone())
                .passive_host(passive.clone())
                .passive_ports(50000..=50100)
                .build()
                .map_err(err)?;
                tokio::spawn(async move {
                    let _permit = permit;
                    let _ = server.service(stream).await;
                    observer.disconnect();
                });
            }
            Ok(())
        })
    });
    Ok(Running {
        clients,
        stop,
        thread,
        address,
        logins,
    })
}
impl Running {
    fn finish(self) -> Result<()> {
        let _ = self.stop.send(());
        self.thread.join().map_err(|_| "FTP 服务异常退出")?
    }
}
#[tauri::command]
pub async fn ftp_server(
    app: AppHandle,
    state: State<'_, Host>,
    action: String,
    options: Option<Options>,
    target: Option<String>,
    message: Option<String>,
) -> Result<Value> {
    let host = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = crate::upgrade::ACTIVITY
            .try_read()
            .map_err(|_| "正在安装升级")?;
        let mut service = host.try_lock().map_err(|_| "FTP 服务正在切换")?;
        if service
            .running
            .as_ref()
            .is_some_and(|s| s.thread.is_finished())
        {
            service.running.take().unwrap().finish()?;
        }
        match action.as_str() {
            "status" => {}
            "send" => {
                let server = service.running.as_ref().ok_or("服务已停止")?;
                server.clients.lock().map_err(err)?.send(
                    target.as_deref().ok_or("请选择客户端")?,
                    message.as_deref().unwrap_or_default(),
                )?;
            }
            "stop" => {
                if let Some(server) = service.running.take() {
                    server.finish()?;
                }
            }
            "pick" | "start" if crate::measure_idle() || crate::is_smoke() => {
                return Err("测试模式仅使用临时目录".into());
            }
            "pick" if service.running.is_none() => {
                if let Some(path) = app.dialog().file().blocking_pick_folder() {
                    let path = path.into_path().map_err(err)?;
                    service.root = Some(path.canonicalize().map_err(err)?);
                }
            }
            "start" if service.running.is_none() => {
                let root = service.root.clone().ok_or("请先选择共享目录")?;
                if root.canonicalize().map_err(err)? != root {
                    return Err("目录已变化，请重新选择".into());
                }
                let mut config = options.ok_or("缺少 FTP 配置")?;
                if config.anonymous {
                    config.password.clear();
                    service.running = Some(launch(root, config)?);
                } else {
                    let user = config.user.clone();
                    let secret = std::mem::take(&mut config.password);
                    service.running = Some(crate::credentials::authenticate(
                        (
                            "ftp-server",
                            &config.bind.to_string(),
                            config.port,
                            &user,
                            "",
                        ),
                        config.credential,
                        secret,
                        |password| {
                            config.password = password;
                            launch(root, config)
                        },
                    )?);
                }
            }
            _ => return Err("请先停止 FTP 服务".into()),
        }
        let running = service.running.as_ref();
        let clients = running.map(|s| s.clients.lock().map_err(err)).transpose()?;
        Ok(json!({
            "online": clients.as_ref().map(|c| c.online.keys().collect::<Vec<_>>()),
            "events": clients.as_ref().map(|c| &c.events),
            "root": service.root,
            "address": running.map(|s| &s.address),
            "logins": running.map(|s| s.logins.load(Ordering::Relaxed))
        }))
    })
    .await
    .map_err(err)?
}

#[test]
fn ftp_loopback_binary_and_shutdown() {
    use std::io::{Cursor, Read};
    let dir = tempfile::tempdir().unwrap();
    let options = Options {
        credential: Default::default(),
        permissions: crate::ftp_access::defaults(),
        bind: Ipv4Addr::LOCALHOST,
        port: 0,
        user: "test".into(),
        password: "fixture".into(),
        passive_host: String::new(),
        anonymous: false,
    };
    let root = dir.path().join("root");
    std::fs::create_dir(&root).unwrap();
    std::fs::write(dir.path().join("private.bin"), [7]).unwrap();
    let server = launch(root, options).unwrap();
    let address = server.address.clone();
    assert!(TcpListener::bind(&address).is_err());
    let mut denied = suppaftp::FtpStream::connect(&address).unwrap();
    assert!(denied.login("test", "wrong").is_err());
    drop(denied);
    let mut ftp = suppaftp::FtpStream::connect(&address).unwrap();
    ftp.login("test", "fixture").unwrap();
    ftp.transfer_type(suppaftp::types::FileType::Binary)
        .unwrap();
    ftp.put_file("data.bin", &mut Cursor::new([0, 255, 13, 10]))
        .unwrap();
    let mut result = vec![];
    ftp.retr_as_buffer("data.bin")
        .unwrap()
        .read_to_end(&mut result)
        .unwrap();
    assert_eq!(result, [0, 255, 13, 10]);
    assert!(ftp.retr_as_buffer("../private.bin").is_err());
    assert!(ftp.cwd("../../").is_err() || ftp.pwd().unwrap() == "/");
    {
        let mut clients = server.clients.lock().unwrap();
        assert_eq!(clients.online.len(), 1);
        assert!(clients.events.iter().any(|s| s.contains("data.bin")));
        assert!(clients.send("offline", "200 hello").is_err());
        assert!(clients.send("broadcast", "200 a\nb").is_err());
        clients.send("broadcast", "200 hello").unwrap();
    }
    let mut message = [0; 11];
    ftp.get_ref()
        .try_clone()
        .unwrap()
        .read_exact(&mut message)
        .unwrap();
    assert_eq!(&message, b"200 hello\r\n");
    ftp.quit().unwrap();
    server.finish().unwrap();
    assert!(std::net::TcpStream::connect(address).is_err());
}
