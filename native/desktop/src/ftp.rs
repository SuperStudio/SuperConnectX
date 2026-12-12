//! 被动模式 FTP 客户端。连接和文件句柄留在 Rust，前端只接收目录和传输结果。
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

pub type Client = Arc<Mutex<Option<FtpStream>>>;
type Result<T> = std::result::Result<T, String>;
#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "lowercase")]
pub enum Request {
    Connect {
        host: String,
        port: u16,
        user: String,
        password: String,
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
fn connect(host: &str, port: u16, user: &str, password: &str) -> Result<FtpStream> {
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
    let mut ftp = FtpStream::connect_with_stream(socket(peer).map_err(err)?)
        .map_err(err)?
        .passive_stream_builder(move |target| {
            // 数据连接只使用控制连接对端的地址，不跟随 PASV 中返回的其他主机。
            socket(SocketAddr::new(peer.ip(), target.port())).map_err(FtpError::ConnectionError)
        });
    ftp.login(user, password).map_err(|_| "FTP 登录失败")?;
    ftp.transfer_type(FileType::Binary).map_err(err)?;
    Ok(ftp)
}
fn list(ftp: &mut FtpStream) -> Result<Reply> {
    let path = ftp.pwd().map_err(err)?;
    let (_, mut stream) = ftp
        .custom_data_command("LIST", &[Status::AboutToSend, Status::AlreadyOpen])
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
fn download(ftp: &mut FtpStream, name: &str, path: &Path) -> Result<u64> {
    if path.exists() {
        return Err("请选择不存在的文件".into());
    }
    let mut tmp = tempfile::NamedTempFile::new_in(path.parent().ok_or("路径无效")?).map_err(err)?;
    let n = ftp
        .retr(name, |reader| {
            io::copy(reader, &mut tmp).map_err(FtpError::ConnectionError)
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
        } = request
        {
            if guard.is_some() {
                return Err("请先断开当前连接".into());
            }
            let mut ftp = connect(&host, port, &user, &password)?;
            let reply = list(&mut ftp)?;
            *guard = Some(ftp);
            return Ok(reply);
        }
        if matches!(request, Request::Disconnect) {
            if let Some(mut ftp) = guard.take() {
                let _ = ftp.quit();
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
                ftp.cwd(name).map_err(err)?;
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
                let previous = list(ftp)?;
                if !previous.message.is_empty()
                    || previous
                        .entries
                        .iter()
                        .any(|f| f.name.eq_ignore_ascii_case(name))
                {
                    return Err("目录不完整或存在同名文件，已取消上传".into());
                }
                let mut file = File::open(&path).map_err(err)?;
                let n = ftp.put_file(name, &mut file).map_err(err)?;
                let mut reply = list(ftp)?;
                reply.message = format!("已上传 {n} 字节");
                Ok(reply)
            }
            _ => unreachable!(),
        }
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
