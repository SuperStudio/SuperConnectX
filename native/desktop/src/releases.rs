//! 帮助与更新只访问项目声明的地址，远端发布说明只作为文本。
use crate::{err, is_smoke, measure_idle};
use semver::Version;
use serde_json::{json, Value};
use std::{process::Command, time::Duration};
const MANIFEST: &str = include_str!("../../../package.json");
const CURRENT: &str = env!("CARGO_PKG_VERSION");
pub fn repo() -> &'static str {
    option_env!("SCX_UPDATE_REPO").unwrap_or("SuperStudio/SuperConnectX")
}
pub fn project() -> String {
    format!("https://github.com/{}", repo())
}
pub fn portable() -> bool {
    cfg!(any(windows, target_os = "linux"))
        && std::env::current_exe()
            .is_ok_and(|p| p.with_file_name("superconnectx.portable").is_file())
}
pub fn suffix() -> Option<&'static str> {
    match (std::env::consts::OS, std::env::consts::ARCH) {
        ("macos", "aarch64") => Some("darwin-arm64.dmg"),
        ("macos", "x86_64") => Some("darwin-x64.dmg"),
        ("windows", "x86_64") if portable() => Some("win32-x64-portable.zip"),
        ("linux", "x86_64") if portable() => Some("linux-x64-portable.tar.gz"),
        ("windows", "x86_64") => Some("win32-x64.exe"),
        ("linux", "x86_64") => Some("linux-x64.deb"),
        _ => None,
    }
}
use scx_core::releases::{
    accepts, feed_versions, index_candidate, index_url, prefer_index, select, valid_tag,
    INDEX_LIMIT,
};
#[tauri::command]
pub async fn check_release() -> Result<Value, String> {
    let mut result = query().await?;
    result["inApp"] = json!(crate::upgrade::enabled());
    result["repository"] = json!(repo());
    Ok(result)
}
async fn query() -> Result<Value, String> {
    let current = Version::parse(CURRENT).map_err(err)?;
    let target = suffix().ok_or("此平台没有预编译包")?;
    if measure_idle() {
        return Err("测量期间禁用联网".into());
    }
    if is_smoke() {
        return Ok(index_candidate(
            r#"{"stable":{"version":"2.99.0","releaseTag":"v1.99.0","releaseNotes":"<b>回归样本</b>"}}"#.as_bytes(),
            &current,
        ).unwrap_or_else(|| json!({"version":current.to_string()})));
    }
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(12))
        .user_agent(concat!("SuperConnectX/", env!("CARGO_PKG_VERSION")))
        .build()
        .map_err(err)?;
    let indexed = async {
        let response = client
            .get(index_url(repo()))
            .timeout(Duration::from_secs(4))
            .send()
            .await
            .ok()?;
        let bytes = read_response_limited(response, INDEX_LIMIT as usize)
            .await
            .ok()?;
        index_candidate(&bytes, &current)
    };
    let (indexed, legacy) = tokio::join!(indexed, query_legacy(&client, &current, target));
    if let Some(info) =
        indexed.filter(|info| legacy.as_ref().map_or(true, |v| prefer_index(info, v)))
    {
        return Ok(info);
    }
    legacy
}

async fn query_legacy(
    client: &reqwest::Client,
    current: &Version,
    target: &str,
) -> Result<Value, String> {
    let response = client
        .get(format!(
            "https://api.github.com/repos/{}/releases?per_page=30",
            repo()
        ))
        .send()
        .await
        .map_err(err)?;
    // Latest 留给 Electron。限流时从订阅选取 2.x 标签，再检查该标签下的精确包名。
    if matches!(response.status().as_u16(), 403 | 429) {
        let feed = client
            .get(format!("{}/releases.atom", project()))
            .send()
            .await
            .map_err(err)?;
        let bytes = read_response(feed).await?;
        let text = std::str::from_utf8(&bytes).map_err(err)?;
        if !text.contains("<feed") {
            return Err("发行订阅格式无效".into());
        }
        for next in feed_versions(repo(), text, current).into_iter().take(5) {
            let url = format!("{}/releases/download/v{next}/SHA256SUMS", project());
            let response = client.get(url).send().await.map_err(err)?;
            if response.status().as_u16() == 404 {
                continue;
            }
            let bytes = read_response(response).await?;
            if has_installer(std::str::from_utf8(&bytes).map_err(err)?, &next, target)? {
                return Ok(json!({"version":next.to_string()}));
            }
        }
        return Ok(
            json!({"version":current.to_string(),"notice":"GitHub 接口限流，订阅中没有更高的兼容版本。"}),
        );
    }
    let bytes = read_response(response).await?;
    let rows: Vec<Value> = serde_json::from_slice(&bytes).map_err(err)?;
    select(&rows, current, target)
}
pub async fn read_response(response: reqwest::Response) -> Result<Vec<u8>, String> {
    read_response_limited(response, 4 * 1024 * 1024).await
}
async fn read_response_limited(
    response: reqwest::Response,
    limit: usize,
) -> Result<Vec<u8>, String> {
    let mut response = response.error_for_status().map_err(err)?;
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(err)? {
        if bytes.len() + chunk.len() > limit {
            return Err("发布信息过大".into());
        }
        bytes.extend_from_slice(&chunk)
    }
    Ok(bytes)
}
fn has_installer(body: &str, version: &Version, target: &str) -> Result<bool, String> {
    let expected = format!("SuperConnectX-v{version}-{target}");
    let mut valid = false;
    for line in body.lines() {
        let Some((hash, name)) = line.split_once("  ") else {
            continue;
        };
        if hash.len() == 64 && hash.bytes().all(|c| c.is_ascii_hexdigit()) {
            valid = true;
            if name == expected {
                return Ok(true);
            }
        }
    }
    if !valid {
        return Err("无法解析发布清单".into());
    }
    Ok(false)
}

#[tauri::command]
pub async fn open_project_link(
    link: String,
    version: Option<String>,
    release_tag: Option<String>,
) -> Result<(), String> {
    if is_smoke() || measure_idle() {
        return Err("测试期间禁止打开浏览器".into());
    }
    let manifest: Value = serde_json::from_str(MANIFEST).map_err(err)?;
    let config = &manifest["app_config"];
    let repo = project();
    // 不接受渲染层传入的任意下载地址或本机文件路径。
    let url = if link == "releases" {
        format!("{repo}/releases")
    } else if matches!(link.as_str(), "download" | "release") {
        let v = Version::parse(&version.ok_or("缺少版本号")?).map_err(err)?;
        if !accepts(&Version::parse(CURRENT).map_err(err)?, &v) {
            return Err("无效的更新版本".into());
        }
        let tag = release_tag.unwrap_or_else(|| format!("v{v}"));
        if !valid_tag(&tag, &v) {
            return Err("无效的发布标签".into());
        }
        if link == "release" {
            format!("{repo}/releases/tag/{tag}")
        } else {
            format!(
                "{repo}/releases/download/{tag}/SuperConnectX-v{v}-{}",
                suffix().ok_or("不支持的平台")?
            )
        }
    } else if link == repo
        || link == format!("{repo}/issues")
        || ["WikiUrl", "JoinGroupUrl"]
            .iter()
            .any(|k| config[*k] == link)
        || manifest["contributors"]
            .as_array()
            .is_some_and(|list| list.iter().any(|c| c["url"] == link))
    {
        link
    } else {
        return Err("无效的项目链接".into());
    };
    tauri::async_runtime::spawn_blocking(move || {
        #[cfg(target_os = "macos")]
        let mut cmd = Command::new("/usr/bin/open");
        #[cfg(target_os = "windows")]
        let mut cmd = Command::new("explorer.exe");
        #[cfg(not(any(target_os = "macos", target_os = "windows")))]
        let mut cmd = Command::new("xdg-open");
        let status = cmd.arg(url).status().map_err(err)?;
        if !status.success() && !cfg!(windows) {
            return Err("浏览器打开失败".to_owned());
        }
        Ok(())
    })
    .await
    .map_err(err)?
}
#[test]
fn only_compatible_updates() {
    let release = |v: &str, target: &str| json!({"draft":false,"prerelease":v.contains('-'),"tag_name":format!("v{v}"),"assets":[{"name":format!("SuperConnectX-v{v}-{target}"),"size":1}]});
    let rows = [
        release("3.0.0", "darwin-arm64.dmg"),
        release("2.3.0", "darwin-x64.dmg"),
        release("3.0.0-1", "darwin-arm64.dmg"),
        release("2.1.0", "darwin-arm64.dmg"),
        release("2.0.1", "darwin-arm64.dmg"),
    ];
    for (cur, expected) in [
        ("2.0.0", "2.1.0"),
        ("2.0.0-4", "2.1.0"),
        ("1.9.0", "1.9.0"),
        ("4.0.0", "4.0.0"),
    ] {
        assert_eq!(
            select(&rows, &Version::parse(cur).unwrap(), "darwin-arm64.dmg").unwrap()["version"],
            expected
        )
    }
}

#[test]
fn fallback_checks_exact_installer() {
    let version = Version::parse("2.1.0").unwrap();
    let line = format!("{}  SuperConnectX-v2.1.0-darwin-arm64.dmg", "a".repeat(64));
    assert!(has_installer(&line, &version, "darwin-arm64.dmg").unwrap());
    assert!(!has_installer(&line, &version, "darwin-x64.dmg").unwrap());
    assert!(!has_installer(
        &line.replace("2.1.0", "3.0.0"),
        &version,
        "darwin-arm64.dmg"
    )
    .unwrap());
    assert!(has_installer("<html>", &version, "darwin-x64.dmg").is_err())
}
#[test]
#[ignore = "手动联网核对发布源，不下载或启动安装程序"]
fn live_release_check() {
    let result = tauri::async_runtime::block_on(check_release()).unwrap();
    println!("发布源返回版本 {}", result["version"]);
}
