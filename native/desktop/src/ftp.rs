//! FTP 客户端。连接和文件句柄留在 Rust，前端只接收目录和传输结果。
use crate::{err, is_smoke, measure_idle};
use serde::{Deserialize, Serialize};
use std::{
    fs::File,
    io::{self, Read},
    net::{SocketAddr, TcpStream, ToSocketAddrs},
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::Duration,
};
use suppaftp::{types::FileType, FtpError, FtpStream, Status};
use tauri::{AppHandle, State};
use tauri_plugin_dialog::DialogExt;

use std::sync::atomic::{AtomicBool, Ordering};
use suppaftp::{FtpResult, Mode};

pub type Client = Arc<Mutex<Option<Connection>>>;
pub struct Connection {
    control: FtpStream,
    connected: Arc<AtomicBool>,
}
impl Connection {
    // PASV 拒绝或数据连接失败 → PORT 一次。建连后服务端可能已执行 STOR，禁止重放。
    fn transfer<T>(
        &mut self,
        mut action: impl FnMut(&mut FtpStream) -> FtpResult<T>,
    ) -> FtpResult<T> {
        self.connected.store(false, Ordering::Relaxed);
        let result = action(&mut self.control);
        if self.connected.load(Ordering::Relaxed) {
            return result;
        }
        let retry = match &result {
            Err(FtpError::UnexpectedResponse(r)) => matches!(
                r.status,
                Status::BadCommand | Status::NotImplemented | Status::CannotOpenDataConnection
            ),
            Err(FtpError::ConnectionError(e)) => {
                e.get_ref().is_some_and(|e| e.is::<PassiveConnectError>())
            }
            _ => false,
        };
        if !retry {
            return result;
        }
        self.control.set_mode(Mode::Active);
        let result = action(&mut self.control);
        self.control.set_mode(Mode::Passive);
        result
    }
}
#[derive(Debug)]
struct PassiveConnectError(io::Error);
impl std::fmt::Display for PassiveConnectError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "PASV 连接失败 {}", self.0)
    }
}
impl std::error::Error for PassiveConnectError {}
type Result<T> = std::result::Result<T, String>;
#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "lowercase")]
pub enum Request {
    Connect {
        host: String,
        port: u16,
        user: String,
        password: String,
        #[serde(default)]
        credential: crate::credentials::Policy,
    },
    List,
    Cd {
        name: String,
    },
    Download {
        name: String,
    },
    Upload,
    Disconnect,
}
#[derive(Serialize)]
pub struct Entry {
    name: String,
    dir: bool,
    size: usize,
}
#[derive(Default, Serialize)]
pub struct Reply {
    path: String,
    entries: Vec<Entry>,
    message: String,
}

fn clean(text: &str) -> bool {
    !text.is_empty() && !text.chars().any(char::is_control)
}
fn filename(text: &str) -> bool {
    clean(text) && !text.contains(['/', '\\', ':']) && text != "." && text != ".."
}
fn socket(addr: SocketAddr) -> io::Result<TcpStream> {
    let stream = TcpStream::connect_timeout(&addr, Duration::from_secs(5))?;
    stream.set_read_timeout(Some(Duration::from_secs(12)))?;
    stream.set_write_timeout(Some(Duration::from_secs(12)))?;
    Ok(stream)
}
fn connect(host: &str, port: u16, user: &str, password: &str) -> Result<Connection> {
    if !clean(host) || !clean(user) || password.chars().any(char::is_control) || port == 0 {
        return Err("请检查 FTP 参数".into());
    }
    if is_smoke()
        && (host != "127.0.0.1" || std::env::var("SCX_LAB_FTP").map_err(err)? != port.to_string())
    {
        return Err("仅允许本机测试服务".into());
    }
    let peer = (host, port)
        .to_socket_addrs()
        .map_err(err)?
        .next()
        .ok_or("主机地址无效")?;
    let connected = Arc::new(AtomicBool::new(false));
    let established = connected.clone();
    let mut ftp = FtpStream::connect_with_stream(socket(peer).map_err(err)?)
        .map_err(err)?
        .active_mode(Duration::from_secs(5))
        .passive_stream_builder(move |target| {
            // 数据连接只使用控制连接对端的地址，不跟随 PASV 中返回的其他主机。
            let stream = socket(SocketAddr::new(peer.ip(), target.port()))
                .map_err(|e| FtpError::ConnectionError(io::Error::other(PassiveConnectError(e))))?;
            established.store(true, Ordering::Relaxed);
            Ok(stream)
        });
    ftp.set_mode(Mode::Passive);
    ftp.login(user, password).map_err(|_| "FTP 登录失败")?;
    ftp.transfer_type(FileType::Binary).map_err(err)?;
    Ok(Connection {
        control: ftp,
        connected,
    })
}
fn list(ftp: &mut Connection) -> Result<Reply> {
    let path = ftp.control.pwd().map_err(err)?;
    let (_, mut stream) = ftp
        .transfer(|c| c.custom_data_command("LIST", &[Status::AboutToSend, Status::AlreadyOpen]))
        .map_err(err)?;
    let mut buf = vec![];
    (&mut stream)
        .take(2_097_153)
        .read_to_end(&mut buf)
        .map_err(err)?;
    if buf.len() > 2_097_152 {
        return Err("目录超过 2 MiB，请选择较小的目录".into());
    }
    stream.finish().map_err(err)?;
    let mut reply = Reply {
        path,
        ..Default::default()
    };
    let mut skipped = 0;
    for line in String::from_utf8(buf)
        .map_err(|_| "FTP 目录不是 UTF-8")?
        .lines()
    {
        let Ok(f) = line.parse::<suppaftp::list::File>() else {
            skipped += 1;
            continue;
        };
        if filename(f.name()) {
            reply.entries.push(Entry {
                name: f.name().into(),
                dir: f.is_directory(),
                size: f.size(),
            });
        }
    }
    if skipped > 0 {
        reply.message = format!("有 {skipped} 项无法识别")
    }
    Ok(reply)
}

// 只有数据流结束且控制连接确认成功，才将临时文件提交到目标路径。
fn download(ftp: &mut Connection, name: &str, path: &Path) -> Result<u64> {
    if path.exists() {
        return Err("请选择不存在的文件".into());
    }
    let mut tmp = tempfile::NamedTempFile::new_in(path.parent().ok_or("路径无效")?).map_err(err)?;
    let n = ftp
        .transfer(|c| {
            c.retr(name, |reader| {
                io::copy(reader, &mut tmp).map_err(FtpError::ConnectionError)
            })
        })
        .map_err(err)?;
    tmp.as_file().sync_all().map_err(err)?;
    tmp.persist_noclobber(path).map_err(err)?;
    Ok(n)
}
fn pick(app: &AppHandle, download: Option<&str>) -> Result<PathBuf> {
    if is_smoke() {
        let dir = PathBuf::from(std::env::var_os("SCX_LAB_TEMP").ok_or("缺少临时目录")?);
        return Ok(dir.join(download.unwrap_or("upload.bin")));
    }
    let picker = app.dialog().file();
    let picked = if let Some(name) = download {
        picker.set_file_name(name).blocking_save_file()
    } else {
        picker.blocking_pick_file()
    };
    picked.ok_or("已取消选择")?.into_path().map_err(err)
}

#[tauri::command]
pub async fn ftp_request(
    app: AppHandle,
    state: State<'_, Client>,
    request: Request,
) -> Result<Reply> {
    if measure_idle() {
        return Err("测量时禁止连接".into());
    }
    let client = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = crate::upgrade::ACTIVITY
            .try_read()
            .map_err(|_| "正在安装升级")?;
        let mut guard = client.try_lock().map_err(|_| "FTP 正忙")?;
        if let Request::Connect {
            host,
            port,
            user,
            password,
            credential,
        } = request
        {
            if guard.is_some() {
                return Err("请先断开当前连接".into());
            }
            let mut ftp = crate::credentials::authenticate(
                ("ftp", &host, port, &user, ""),
                credential,
                password,
                |secret| connect(&host, port, &user, &secret),
            )?;
            let reply = list(&mut ftp)?;
            GENERATION.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            *guard = Some(ftp);
            return Ok(reply);
        }
        if matches!(request, Request::Disconnect) {
            if let Some(mut ftp) = guard.take() {
                let _ = ftp.control.quit();
            }
            return Ok(Reply::default());
        }
        let ftp = guard.as_mut().ok_or("FTP 未连接")?;
        match request {
            Request::List => list(ftp),
            Request::Cd { name } => {
                if !filename(&name) && name != ".." {
                    return Err("目录名无效".into());
                }
                ftp.control.cwd(name).map_err(err)?;
                list(ftp)
            }
            Request::Download { name } => {
                if !filename(&name) {
                    return Err("文件名无效".into());
                }
                let path = pick(&app, Some(&name))?;
                let bytes = download(ftp, &name, &path)?;
                Ok(Reply {
                    message: format!("已下载 {bytes} 字节"),
                    ..Default::default()
                })
            }
            Request::Upload => {
                let path = pick(&app, None)?;
                let name = path
                    .file_name()
                    .and_then(|v| v.to_str())
                    .filter(|v| filename(v))
                    .ok_or("文件名无效")?;
                upload(ftp, &path, name)
            }
            _ => unreachable!(),
        }
    })
    .await
    .map_err(err)?
}

fn upload(ftp: &mut Connection, path: &Path, name: &str) -> Result<Reply> {
    upload_file(ftp, File::open(path).map_err(err)?, name)
}
fn upload_file(ftp: &mut Connection, mut file: File, name: &str) -> Result<Reply> {
    let previous = list(ftp)?;
    if !previous.message.is_empty()
        || previous
            .entries
            .iter()
            .any(|f| f.name.eq_ignore_ascii_case(name))
    {
        return Err("目录不完整或存在同名文件，已取消上传".into());
    }
    let n = ftp.transfer(|c| c.put_file(name, &mut file)).map_err(err)?;
    let mut reply = list(ftp)?;
    reply.message = format!("已上传 {n} 字节");
    Ok(reply)
}

// 会话 ID 只在控制连接存续期间有效。即使重连同一地址也不能继承旧租约。
static GENERATION: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
fn ftp_id() -> String {
    format!(
        "ftp-{}",
        GENERATION.load(std::sync::atomic::Ordering::SeqCst)
    )
}
#[tauri::command]
pub fn ftp_session(state: State<'_, Client>) -> Option<String> {
    state.try_lock().ok()?.as_ref().map(|_| ftp_id())
}
struct Approval {
    ticket: String,
    session: String,
    remote: String,
    file: File,
}
static APPROVAL: Mutex<Option<Approval>> = Mutex::new(None);

// 选择器可能打开很久。只保留用户实际选中的句柄，等待前端复查租约后再使用一次。
#[tauri::command]
pub async fn ftp_authorize(
    app: AppHandle,
    host: State<'_, crate::mcp::Host>,
    session_id: String,
    local_file_path: String,
    remote_file_name: String,
) -> Result<String> {
    if !filename(&remote_file_name) || !host.export_allowed() || session_id != ftp_id() {
        return Err("FTP 上传请求无效".into());
    }
    let file = tauri::async_runtime::spawn_blocking(move || -> Result<File> {
        let path = pick(&app, None)?;
        if path != Path::new(&local_file_path) || !path.symlink_metadata().map_err(err)?.is_file() {
            return Err("选择的文件与上传请求不一致".into());
        }
        File::open(path).map_err(err)
    })
    .await
    .map_err(err)??;
    let ticket = crate::mcp::random_id()?;
    *APPROVAL.lock().map_err(err)? = Some(Approval {
        ticket: ticket.clone(),
        session: session_id,
        remote: remote_file_name,
        file,
    });
    let expire = ticket.clone();
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_secs(10)).await;
        if let Ok(mut slot) = APPROVAL.lock() {
            slot.take_if(|a| a.ticket == expire);
        }
    });
    Ok(ticket)
}

#[tauri::command]
pub async fn ftp_export(
    state: State<'_, Client>,
    host: State<'_, crate::mcp::Host>,
    ticket: String,
) -> Result<serde_json::Value> {
    let client = state.inner().clone();
    let host = host.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let approval = APPROVAL
            .lock()
            .map_err(err)?
            .take_if(|a| a.ticket == ticket)
            .ok_or("文件授权已过期")?;
        let mut guard = client.try_lock().map_err(|_| "FTP 正忙")?;
        if !host.export_allowed() || approval.session != ftp_id() {
            return Err("FTP 会话或权限已变更".into());
        }
        let result = upload_file(
            guard.as_mut().ok_or("FTP 未连接")?,
            approval.file,
            &approval.remote,
        )?;
        Ok(serde_json::json!({"success":true,"message":result.message}))
    })
    .await
    .map_err(err)?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_single_file_names() {
        for invalid in ["", "..", "a/b", "a\\b", "a\r\n", "C:x"] {
            assert!(!filename(invalid))
        }
        assert!(filename("设备 数据.bin"))
    }
}

#[test]
fn active_fallback_before_transfer_only() {
    use std::io::{BufRead, BufReader, Write};
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    let server = std::thread::spawn(move || {
        let (mut ctrl, _) = listener.accept().unwrap();
        ctrl.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
        ctrl.write_all(b"220 ready\r\n").unwrap();
        let mut data = None;
        let mut uploaded = Vec::new();
        for line in BufReader::new(ctrl.try_clone().unwrap()).lines() {
            let line = line.unwrap();
            let reply = match line.split_whitespace().next().unwrap() {
                "USER" => "230 ok",
                "TYPE" => "200 binary",
                "PASV" => "502 unsupported",
                "PORT" => {
                    let octets: Vec<u8> =
                        line[5..].split(',').map(|v| v.parse().unwrap()).collect();
                    assert_eq!(&octets[..4], &[127, 0, 0, 1]);
                    data = Some(
                        TcpStream::connect((
                            "127.0.0.1",
                            u16::from_be_bytes([octets[4], octets[5]]),
                        ))
                        .unwrap(),
                    );
                    "200 ready"
                }
                "STOR" => {
                    ctrl.write_all(b"150 send\r\n").unwrap();
                    data.take().unwrap().read_to_end(&mut uploaded).unwrap();
                    "226 complete"
                }
                _ => panic!("意外命令 {line}"),
            };
            writeln!(ctrl, "{reply}\r").unwrap();
            if !uploaded.is_empty() {
                break;
            }
        }
        uploaded
    });
    let mut ftp = connect("127.0.0.1", port, "user", "pass").unwrap();
    let flag = ftp.connected.clone();
    let mut calls = 0;
    let result: FtpResult<()> = ftp.transfer(|_| {
        calls += 1;
        flag.store(true, Ordering::Relaxed);
        Err(FtpError::ConnectionError(io::Error::other(
            PassiveConnectError(io::Error::other("after connect")),
        )))
    });
    assert!(result.is_err());
    assert_eq!(calls, 1);
    ftp.transfer(|c| c.put_file("a.bin", &mut &b"abc"[..]))
        .unwrap();
    assert_eq!(server.join().unwrap(), b"abc");
}
