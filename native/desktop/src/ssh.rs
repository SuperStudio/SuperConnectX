//! 使用 Tauri 现有的 Tokio 运行时。握手和通道读写只在连接工作线程中等待。
use crate::{err, transport::WAIT};
use russh::{
    client,
    keys::{decode_secret_key, HashAlg, PrivateKey, PrivateKeyWithHashAlg, PublicKeyOrCertificate},
    Channel, ChannelMsg,
};
use std::{io, sync::Arc, time::Duration};
use tokio::{runtime::Handle, time::timeout};

pub enum Auth {
    Password(String),
    Key(Arc<PrivateKey>),
}
impl Auth {
    // 私钥只在 Rust 中读取，文件路径和密钥内容都不经过 WebView 或配置文件。
    pub fn select(app: &tauri::AppHandle, passphrase: &str) -> Result<Self, String> {
        use tauri_plugin_dialog::DialogExt;
        let path = if crate::is_smoke() {
            crate::profiles::directory(app)?.join("client.key")
        } else {
            app.dialog()
                .file()
                .set_title("选择 SSH 私钥")
                .blocking_pick_file()
                .ok_or("已取消选择私钥")?
                .into_path()
                .map_err(err)?
        };
        let file = std::fs::File::open(path).map_err(|_| "无法读取私钥")?;
        let bytes = crate::profiles::bounded(file)?;
        let text = std::str::from_utf8(&bytes).map_err(|_| "请使用文本格式的私钥")?;
        // 空口令保留原来的未加密私钥流程，解密错误不包含路径、口令或原始密钥。
        let key = decode_secret_key(text, (!passphrase.is_empty()).then_some(passphrase))
            .map_err(|_| "SSH 私钥格式不支持或私钥口令错误")?;
        Ok(Self::Key(Arc::new(key)))
    }
}
struct Pin(String);
impl client::Handler for Pin {
    type Error = russh::Error;
    async fn check_server_key(
        &mut self,
        key: &PublicKeyOrCertificate,
    ) -> Result<bool, Self::Error> {
        // 不自动信任首次连接，也不把网络返回的指纹写进配置。
        Ok(key.public_key().fingerprint(HashAlg::Sha256).to_string() == self.0)
    }
}

pub struct Shell {
    runtime: Handle,
    _session: client::Handle<Pin>,
    channel: Channel<client::Msg>,
    pending: Vec<u8>,
    offset: usize,
    size: (u32, u32),
}
impl Shell {
    pub fn connect(
        host: &str,
        port: u16,
        user: String,
        auth: Auth,
        pin: String,
        size: (u32, u32),
    ) -> Result<Self, String> {
        if user.trim().is_empty()
            || matches!(&auth, Auth::Password(s) if s.is_empty())
            || !pin.starts_with("SHA256:")
            || pin.len() != 50
        {
            return Err("请提供用户名、认证信息和已核实的 SHA256 主机指纹".into());
        }
        let runtime = Handle::current();
        runtime.clone().block_on(async {
            timeout(Duration::from_secs(12), async {
                let mut session =
                    client::connect(Arc::new(client::Config::default()), (host, port), Pin(pin))
                        .await
                        .map_err(|e| format!("SSH 握手失败，请核对地址与主机指纹：{e}"))?;
                let result = match auth {
                    Auth::Password(password) => session.authenticate_password(user, password).await,
                    Auth::Key(key) => {
                        let hash = session
                            .best_supported_rsa_hash()
                            .await
                            .map_err(err)?
                            .flatten();
                        session
                            .authenticate_publickey(user, PrivateKeyWithHashAlg::new(key, hash))
                            .await
                    }
                }
                .map_err(err)?;
                if !result.success() {
                    return Err("SSH 认证失败".into());
                }
                let mut channel = session.channel_open_session().await.map_err(err)?;
                channel
                    .request_pty(true, "xterm-256color", size.0, size.1, 0, 0, &[])
                    .await
                    .map_err(err)?;
                if !matches!(channel.wait().await, Some(ChannelMsg::Success)) {
                    return Err("SSH 服务端拒绝分配终端".into());
                }
                channel.request_shell(true).await.map_err(err)?;
                if !matches!(channel.wait().await, Some(ChannelMsg::Success)) {
                    return Err("SSH 服务端拒绝打开 Shell".into());
                }
                Ok(Self {
                    runtime,
                    _session: session,
                    channel,
                    pending: vec![],
                    offset: 0,
                    size,
                })
            })
            .await
            .map_err(|_| "SSH 连接超时".to_string())?
        })
    }
    pub fn resize(&mut self, size: (u32, u32)) -> io::Result<()> {
        if self.size != size {
            self.runtime
                .block_on(async {
                    timeout(
                        Duration::from_secs(2),
                        self.channel.window_change(size.0, size.1, 0, 0),
                    )
                    .await
                })
                .map_err(io::Error::other)?
                .map_err(io::Error::other)?;
            self.size = size;
        }
        Ok(())
    }
    pub fn send(&self, bytes: &[u8]) -> io::Result<usize> {
        self.runtime
            .block_on(async { timeout(Duration::from_secs(3), self.channel.data(bytes)).await })
            .map_err(io::Error::other)?
            .map_err(io::Error::other)?;
        Ok(bytes.len())
    }
    pub fn receive(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        // 单个 SSH 包可能大于采集缓冲区，下一轮先消费剩余内容。
        if self.offset == self.pending.len() {
            let msg = self
                .runtime
                .block_on(async { timeout(WAIT, self.channel.wait()).await });
            match msg {
                Ok(Some(ChannelMsg::Data { data } | ChannelMsg::ExtendedData { data, .. })) => {
                    self.pending.clear();
                    self.pending.extend_from_slice(&data);
                    self.offset = 0;
                }
                Ok(None | Some(ChannelMsg::Eof | ChannelMsg::Close)) => {
                    return Err(io::Error::new(
                        io::ErrorKind::UnexpectedEof,
                        "SSH 连接已结束",
                    ))
                }
                _ => return Ok(0),
            }
        }
        let n = buf.len().min(self.pending.len() - self.offset);
        buf[..n].copy_from_slice(&self.pending[self.offset..self.offset + n]);
        self.offset += n;
        Ok(n)
    }
}
impl Drop for Shell {
    fn drop(&mut self) {
        let _ = self
            .runtime
            .block_on(async { timeout(Duration::from_millis(500), self.channel.close()).await });
    }
}

// 探测只进行密钥交换。主动拒绝主机密钥，绝不进入用户认证。
struct Probe(Option<tokio::sync::oneshot::Sender<String>>);
impl client::Handler for Probe {
    type Error = russh::Error;
    async fn check_server_key(
        &mut self,
        key: &PublicKeyOrCertificate,
    ) -> Result<bool, Self::Error> {
        if let Some(sender) = self.0.take() {
            let _ = sender.send(key.public_key().fingerprint(HashAlg::Sha256).to_string());
        }
        Ok(false)
    }
}

#[tauri::command]
pub async fn ssh_fingerprint(
    app: tauri::AppHandle,
    host: String,
    port: u16,
) -> Result<String, String> {
    if port == 0
        || host.trim().is_empty()
        || (crate::is_smoke()
            && (host != "127.0.0.1" || std::env::var("SCX_LAB_SSH").ok() != Some(port.to_string())))
    {
        return Err("请核对 SSH 地址".into());
    }
    let (tx, mut rx) = tokio::sync::oneshot::channel();
    let _handshake = timeout(
        Duration::from_secs(8),
        client::connect(
            Arc::new(client::Config::default()),
            (host.as_str(), port),
            Probe(Some(tx)),
        ),
    )
    .await
    .map_err(|_| "获取主机指纹超时")?;
    let pin = rx
        .try_recv()
        .map_err(|_| "未获取主机指纹，请检查 SSH 服务")?;
    // 旧版 TOFU 记录只作交叉检查，不能代替用户确认，也不允许外部 ZIP 覆盖信任。
    let dir = crate::desktop_ui::legacy_dir(&app)?;
    if let Some(known) = crate::desktop_ui::read(&dir, "ssh-known-hosts.json") {
        check_previous(&known, &host, port, &pin)?;
    }
    Ok(pin)
}

fn check_previous(
    known: &serde_json::Value,
    host: &str,
    port: u16,
    pin: &str,
) -> Result<(), String> {
    if let Some(old) = known["hosts"][format!("{host}:{port}")]["fingerprint"].as_str() {
        if old != pin {
            return Err("主机指纹与 1.x 信任记录不同，请联系管理员核实密钥变更".into());
        }
    }
    Ok(())
}

#[test]
fn historical_pin_is_host_and_port_specific() {
    let known = serde_json::json!({"hosts":{"example:22":{"fingerprint":"old"}}});
    assert!(check_previous(&known, "example", 22, "old").is_ok());
    assert!(check_previous(&known, "example", 22, "new").is_err());
    assert!(check_previous(&known, "example", 2222, "new").is_ok());
}
