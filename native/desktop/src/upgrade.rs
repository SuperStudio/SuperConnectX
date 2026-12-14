//! 下载地址固定到构建时的仓库和架构。界面只传版本及发布标签，主进程构造并验证下载地址。
use crate::{err, is_smoke, measure_idle, releases};
use semver::Version;
use serde_json::{json, Value};
use std::{
    sync::{Mutex, RwLock},
    time::{Duration, Instant},
};
use tauri::{ipc::Channel, AppHandle, Manager, State};
use tauri_plugin_updater::{Update, UpdaterExt};
use tokio::sync::oneshot;

const KEY: &str = match option_env!("SCX_UPDATER_PUBLIC_KEY") {
    Some(k) => k,
    None => "",
};
const MAX: u64 = 256 * 1024 * 1024;
pub static ACTIVITY: RwLock<()> = RwLock::new(());
type Result<T> = std::result::Result<T, String>;
#[derive(Default)]
pub struct Upgrade {
    task: Mutex<Task>,
}
#[derive(Default)]
struct Task {
    cancel: Option<oneshot::Sender<()>>,
    busy: bool,
    ready: Option<(Update, Vec<u8>)>,
    installing: bool,
}
pub fn enabled() -> bool {
    is_smoke()
        || (!KEY.is_empty() && !measure_idle() && !releases::portable() && supported_bundle())
}
fn supported_bundle() -> bool {
    #[cfg(target_os = "macos")]
    {
        std::env::current_exe().is_ok_and(|p| {
            p.ancestors()
                .nth(3)
                .is_some_and(|p| p.extension().is_some_and(|x| x == "app"))
        })
    }
    #[cfg(target_os = "linux")]
    {
        matches!(
            tauri::utils::platform::bundle_type(),
            Some(tauri::utils::config::BundleType::Deb)
        )
    }
    #[cfg(windows)]
    {
        true
    }
}
fn platform() -> Result<(&'static str, &'static str)> {
    match releases::suffix() {
        Some("darwin-arm64.dmg") => Ok(("darwin-aarch64", "darwin-arm64.app.tar.gz")),
        Some("darwin-x64.dmg") => Ok(("darwin-x86_64", "darwin-x64.app.tar.gz")),
        Some("linux-x64.deb") => Ok(("linux-x86_64", "linux-x64.deb")),
        Some("win32-x64.exe") => Ok(("windows-x86_64", "win32-x64.exe")),
        _ => Err("当前平台缺少升级包".into()),
    }
}
fn release_dir(version: &str, release_tag: Option<&str>, current: &str) -> Result<String> {
    let v = Version::parse(version).map_err(err)?;
    let here = Version::parse(current).map_err(err)?;
    if version != v.to_string() || !scx_core::releases::accepts(&here, &v) {
        return Err("仅支持更高的 2.x 版本，正式版不能升级到预发布版".into());
    }
    let default_tag = format!("v{v}");
    let tag = release_tag.unwrap_or(&default_tag);
    if !scx_core::releases::valid_tag(tag, &v) {
        return Err("无效的发布标签".into());
    }
    Ok(format!("{}/releases/download/{tag}", releases::project()))
}
fn validate(manifest: &Value, version: &str, dir: &str) -> Result<(String, u64)> {
    let (target, suffix) = platform()?;
    let item = &manifest["platforms"][target];
    let file = format!("SuperConnectX-v{version}-{suffix}");
    let len = item["size"].as_u64().unwrap_or(0);
    if manifest["version"] != version
        || item["url"] != format!("{dir}/{file}")
        || !(1..=MAX).contains(&len)
        || !item["signature"]
            .as_str()
            .is_some_and(|v| !v.is_empty() && v.len() < 4096)
    {
        return Err("更新清单的仓库、版本、架构、大小或签名无效".into());
    }
    Ok((file, len))
}
fn check_signature(update: &Update, bytes: &[u8], file: &str) -> Result<()> {
    update
        .verify(bytes)
        .map_err(|e| format!("更新签名或版本校验失败，{e}"))?;
    // 不同架构可能共用同一密钥和版本，还须核对签名所绑定的文件名。
    use base64::{engine::general_purpose::STANDARD, Engine};
    let raw = STANDARD.decode(update.signature.trim()).map_err(err)?;
    let name = format!("file:{file}");
    if !std::str::from_utf8(&raw)
        .map_err(err)?
        .lines()
        .nth(2)
        .and_then(|line| line.strip_prefix("trusted comment: "))
        .is_some_and(|c| c.split('\t').any(|s| s == name))
    {
        return Err("更新签名与本机平台不符".into());
    }
    Ok(())
}

async fn fetch(
    app: &AppHandle,
    version: &str,
    release_tag: Option<&str>,
    progress: &Channel<Value>,
) -> Result<(Update, Vec<u8>)> {
    if !enabled() {
        return Err("当前构建未配置应用内升级，请从发布页安装".into());
    }
    let dir = release_dir(version, release_tag, env!("CARGO_PKG_VERSION"))?;
    let url = format!("{dir}/latest.json");
    let client = reqwest::Client::builder()
        .https_only(true)
        .connect_timeout(Duration::from_secs(12))
        .timeout(Duration::from_secs(180))
        .user_agent("SuperConnectX updater")
        .build()
        .map_err(err)?;
    // 隐藏测试只接受脚本生成的临时公钥和虚拟包，永不访问网络或调用安装器。
    let (manifest, key, fixture): (Value, String, Option<Vec<u8>>) = if is_smoke() {
        let root = std::path::PathBuf::from(std::env::var("SCX_LAB_TEMP").map_err(err)?);
        let data: Value =
            serde_json::from_slice(&std::fs::read(root.join("upgrade-test.json")).map_err(err)?)
                .map_err(err)?;
        (
            data["manifest"].clone(),
            data["key"].as_str().ok_or("测试公钥缺失")?.into(),
            Some(b"SCX verified update fixture".to_vec()),
        )
    } else {
        let response = client
            .get(&url)
            .timeout(Duration::from_secs(15))
            .send()
            .await
            .map_err(err)?;
        let data = releases::read_response(response).await?;
        (
            serde_json::from_slice(&data).map_err(err)?,
            KEY.to_owned(),
            None,
        )
    };
    let (file, len) = validate(&manifest, version, &dir)?;
    let updater = app
        .updater_builder()
        .endpoints(vec![url.parse().map_err(err)?])
        .map_err(err)?
        .pubkey(key)
        .build()
        .map_err(err)?;
    let update = updater
        .restore_update(manifest.clone())
        .map_err(err)?
        .ok_or("版本已过期")?;
    let report = |size: usize| {
        let _ =
            progress.send(json!({"total":len,"transferred":size,"percent":size as u64*100/len}));
    };
    let bytes = if let Some(bytes) = fixture {
        if update.verify(b"corrupted").is_ok() {
            return Err("错误接受了损坏的安装包".into());
        }
        let mut changed = manifest;
        changed["version"] = json!("99.0.1");
        if updater
            .restore_update(changed)
            .map_err(err)?
            .ok_or("篡改测试失败")?
            .verify(&bytes)
            .is_ok()
        {
            return Err("错误接受了错误的签名版本".into());
        }
        bytes
    } else {
        let mut response = client
            .get(update.download_url.clone())
            .send()
            .await
            .map_err(err)?
            .error_for_status()
            .map_err(err)?;
        if response.content_length().is_some_and(|n| n != len) {
            return Err("安装包大小与清单不符".into());
        }
        let mut bytes = Vec::new();
        let mut last = Instant::now();
        while let Some(chunk) = response.chunk().await.map_err(err)? {
            if (bytes.len() + chunk.len()) as u64 > len {
                return Err("升级包过大".into());
            }
            bytes.extend_from_slice(&chunk);
            if last.elapsed() >= Duration::from_millis(90) {
                report(bytes.len());
                last = Instant::now()
            }
        }
        bytes
    };
    if bytes.len() as u64 != len {
        return Err("更新下载不完整".into());
    }
    check_signature(&update, &bytes, &file)?;
    report(bytes.len());
    Ok((update, bytes))
}

#[tauri::command]
pub async fn download_upgrade(
    app: AppHandle,
    state: State<'_, Upgrade>,
    version: String,
    release_tag: Option<String>,
    progress: Channel<Value>,
) -> Result<()> {
    let (cancel, rx) = oneshot::channel();
    {
        let mut task = state.task.lock().map_err(err)?;
        if task.busy || task.installing {
            return Err("已有升级任务".into());
        }
        task.ready = None;
        task.busy = true;
        task.cancel = Some(cancel);
    }
    let outcome = tokio::select! {
        _ = rx => Err("下载已取消".into()),
        result = fetch(&app, &version, release_tag.as_deref(), &progress) => result
    };
    let mut task = state.task.lock().map_err(err)?;
    task.busy = false;
    if task.cancel.take().is_none() {
        return Err("下载已取消".into());
    }
    task.ready = Some(outcome?);
    Ok(())
}
#[tauri::command]
pub fn cancel_upgrade(state: State<'_, Upgrade>) -> Result<()> {
    let mut task = state.task.lock().map_err(err)?;
    // 由下载任务清除 busy，防止旧回调覆盖下一次下载。
    if let Some(cancel) = task.cancel.take() {
        let _ = cancel.send(());
    }
    task.ready = None;
    Ok(())
}

#[tauri::command]
pub async fn install_upgrade(app: AppHandle, version: String) -> Result<()> {
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = ACTIVITY
            .try_write()
            .map_err(|_| "请等待连接或文件操作结束")?;
        if crate::sessions::has_active(app.state::<crate::sessions::Sessions>().inner())?
            || crate::ftp_server::active(app.state::<crate::ftp_server::Host>().inner())
            || app
                .state::<crate::ftp::Client>()
                .try_lock()
                .map_or(true, |s| s.is_some())
        {
            return Err("请先断开终端和 FTP 连接，日志写入完成后再安装".into());
        }
        let state = app.state::<Upgrade>();
        let mut task = state.task.lock().map_err(err)?;
        let (update, bytes) = task.ready.as_ref().ok_or("请先下载更新")?;
        if is_smoke() || measure_idle() {
            return Err("测试模式禁止安装".into());
        }
        if version != update.version || !enabled() {
            return Err("安装请求与已验证版本不一致".into());
        }
        if task.installing {
            return Err("正在安装".into());
        }
        // Tauri 在安装前再次验签，Windows 会直接启动 NSIS 并退出。
        update.install(bytes).map_err(err)?;
        task.installing = true;
        drop(task);
        app.request_restart();
        Ok(())
    })
    .await
    .map_err(err)?
}

#[test]
fn only_newer_matching_builds() {
    for bad in [
        "3.0.0",
        "1.9.0",
        "2.0.0",
        "2.0.1-1",
        "2.0.0+fake",
        "../latest",
    ] {
        assert!(release_dir(bad, None, "2.0.0").is_err())
    }
    let dir = release_dir("2.0.0-12", Some("v1.2.17"), "2.0.0-11").unwrap();
    assert!(dir.ends_with("/v1.2.17"));
    assert!(release_dir("2.0.0-12", Some("v2.0.0-13"), "2.0.0-11").is_err());
    assert!(release_dir("2.0.0-12", None, "2.0.0-11")
        .unwrap()
        .ends_with("/v2.0.0-12"));
    let (target, suffix) = platform().unwrap();
    let mut data = json!({"version":"2.0.0-12","platforms":{(target):{"url":format!("{dir}/SuperConnectX-v2.0.0-12-{suffix}"),"signature":"sample","size":123}}});
    assert!(validate(&data, "2.0.0-12", &dir).is_ok());
    data["platforms"][target]["url"] = json!("https://example.com/other");
    assert!(validate(&data, "2.0.0-12", &dir).is_err());
}
