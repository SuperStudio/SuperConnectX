//! 只信任编译时选定的仓库和公钥。先验证整个归档及受签名保护的文件名、版本，再读取唯一的程序。
use crate::{output, REPO, VERSION};
use anyhow::{anyhow, ensure, Context, Result};
use base64::{engine::general_purpose::STANDARD, Engine};
use minisign_verify::{PublicKey, Signature};
use reqwest::blocking::Client;
use reqwest::blocking::Response;
use scx_core::releases::{index_candidate, index_url, INDEX_LIMIT};
use semver::Version;
use serde_json::{json, Value};
use std::{
    io::{self, Cursor, IsTerminal, Read, Write},
    path::Path,
    time::Duration,
};

const MAX: u64 = 64 * 1024 * 1024;
const KEY: &str = match option_env!("SCX_UPDATER_PUBLIC_KEY") {
    Some(s) => s,
    None => "",
};
pub fn enabled() -> bool {
    !KEY.is_empty()
}
pub fn managed(path: &Path) -> bool {
    // macOS 从 PATH 中的软链接启动时可能保留链接路径。入口或实际文件在完整包内
    // 都交由桌面端更新，避免 cx 单独替换包内程序。
    bundled_path(path)
        || path
            .canonicalize()
            .is_ok_and(|target| target != path && bundled_path(&target))
}
fn bundled_path(path: &Path) -> bool {
    path.ancestors()
        .any(|p| p.extension().is_some_and(|s| s.eq_ignore_ascii_case("app")))
        || path == Path::new("/usr/bin/cx")
        || path.parent().is_some_and(|dir| {
            dir.join("superconnectx.portable").is_file()
                || dir.join("superconnectx.exe").is_file()
                || dir.join("../superconnectx.exe").is_file()
        })
}
fn suffix() -> Result<&'static str> {
    Ok(match (std::env::consts::OS, std::env::consts::ARCH) {
        ("macos", "aarch64") => "darwin-arm64-cli.tar.gz",
        ("macos", "x86_64") => "darwin-x64-cli.tar.gz",
        ("linux", "x86_64") => "linux-x64-cli.tar.gz",
        ("windows", "x86_64") => "win32-x64-cli.zip",
        _ => anyhow::bail!("尚无此架构的独立发行包"),
    })
}
fn fetch(client: &Client, url: &str, limit: u64) -> Result<Vec<u8>> {
    read_download(client.get(url).send()?, limit)
}
fn read_download(response: Response, limit: u64) -> Result<Vec<u8>> {
    let response = response.error_for_status()?;
    ensure!(
        response.content_length().is_none_or(|n| n <= limit),
        "下载超出长度上限"
    );
    let mut data = Vec::new();
    response.take(limit + 1).read_to_end(&mut data)?;
    ensure!(
        !data.is_empty() && data.len() as u64 <= limit,
        "下载内容为空或过大"
    );
    Ok(data)
}
fn verify(key: &str, sig: &[u8], bytes: &[u8], file: &str, version: &str) -> Result<()> {
    let decode = |s: &str| -> Result<String> { Ok(String::from_utf8(STANDARD.decode(s.trim())?)?) };
    let pk = PublicKey::decode(&decode(key)?)?;
    let signature = Signature::decode(&decode(std::str::from_utf8(sig)?)?)?;
    pk.verify(bytes, &signature, false)
        .context("CLI 更新签名不匹配")?;
    for (field, expected) in [("file:", file), ("version:", version)] {
        let mut values = signature
            .trusted_comment()
            .split('\t')
            .filter_map(|s| s.strip_prefix(field));
        ensure!(
            values.next() == Some(expected) && values.next().is_none(),
            "签名绑定的文件名或版本不符"
        );
    }
    Ok(())
}
fn unpack(data: &[u8], zip: bool, out: &mut impl Write) -> Result<()> {
    // 手动复制内容到私有临时文件，不使用归档内路径或权限，不执行下载的脚本。
    let n = if zip {
        let mut archive = zip::ZipArchive::new(Cursor::new(data))?;
        ensure!(archive.len() == 1, "压缩包必须只有一个程序");
        let entry = archive.by_index(0)?;
        ensure!(
            entry.is_file()
                && !entry.is_symlink()
                && entry.name() == "cx.exe"
                && entry.size() <= MAX,
            "错误的 Windows 归档"
        );
        let size = entry.size();
        let n = io::copy(&mut entry.take(MAX + 1), out)?;
        ensure!(n == size, "解压长度不符");
        n
    } else {
        let mut archive = tar::Archive::new(flate2::read::GzDecoder::new(data).take(MAX + 65536));
        let mut items = archive.entries()?;
        let mut item = items.next().context("空归档")??;
        ensure!(
            item.header().entry_type().is_file()
                && item.path()?.as_ref() == Path::new("cx")
                && item.size() <= MAX,
            "错误的 Unix 归档"
        );
        let size = item.size();
        let n = io::copy(&mut item, out)?;
        ensure!(items.next().is_none() && size == n, "归档内容不符");
        n
    };
    ensure!((1..=MAX).contains(&n), "解压后的程序大小无效");
    Ok(())
}
fn select(rows: &[Value], current: &Version, target: &str) -> Result<Version> {
    let info = scx_core::releases::select(rows, current, target).map_err(anyhow::Error::msg)?;
    let v = Version::parse(info["version"].as_str().context("版本无效")?)?;
    if v != *current {
        let sig = format!("SuperConnectX-v{v}-{target}.sig");
        ensure!(
            rows.iter().any(|r| r["tag_name"] == format!("v{v}")
                && r["assets"]
                    .as_array()
                    .is_some_and(|a| a.iter().any(|item| item["name"] == sig))),
            "此版本未发布 CLI 签名，已拒绝安装"
        )
    }
    Ok(v)
}
fn fallback(client: &Client, here: &Version, target: &str) -> Result<Version> {
    let feed = fetch(
        client,
        &format!("https://github.com/{REPO}/releases.atom"),
        4 * 1024 * 1024,
    )?;
    let text = std::str::from_utf8(&feed)?;
    ensure!(text.contains("<feed"), "发行订阅格式无效");
    for next in scx_core::releases::feed_versions(REPO, text, here)
        .into_iter()
        .take(5)
    {
        let url = format!("https://github.com/{REPO}/releases/download/v{next}/SHA256SUMS");
        let data = match fetch(client, &url, 65536) {
            Ok(data) => data,
            Err(e)
                if e.downcast_ref::<reqwest::Error>().and_then(|e| e.status())
                    == Some(reqwest::StatusCode::NOT_FOUND) =>
            {
                continue
            }
            Err(e) => return Err(e),
        };
        let text = std::str::from_utf8(&data)?;
        let has = |name: &str| {
            text.lines().any(|line| {
                line.split_once("  ").is_some_and(|(hash, f)| {
                    f == name && hash.len() == 64 && hash.bytes().all(|c| c.is_ascii_hexdigit())
                })
            })
        };
        let file = format!("SuperConnectX-v{next}-{target}");
        if has(&file) && has(&format!("{file}.sig")) {
            return Ok(next);
        }
    }
    Ok(here.clone())
}

fn legacy_release(client: &Client, here: &Version, target: &str) -> Result<Version> {
    let result = fetch(
        client,
        &format!("https://api.github.com/repos/{REPO}/releases?per_page=30"),
        4 * 1024 * 1024,
    );
    match result {
        Ok(data) => select(&serde_json::from_slice::<Vec<Value>>(&data)?, here, target),
        Err(e)
            if matches!(
                e.downcast_ref::<reqwest::Error>()
                    .and_then(|e| e.status())
                    .map(|s| s.as_u16()),
                Some(403 | 429)
            ) =>
        {
            eprintln!("GitHub API 限流，改用同仓库的发行订阅和校验清单");
            fallback(client, here, target)
        }
        Err(e) => Err(e),
    }
}

fn choose_release(legacy: Result<Version>, indexed: Option<Value>) -> Result<(Version, String)> {
    if let Some((version, tag)) = indexed.as_ref().and_then(|entry| {
        Some((
            Version::parse(entry["version"].as_str()?).ok()?,
            entry["releaseTag"].as_str()?,
        ))
    }) {
        if !legacy
            .as_ref()
            .is_ok_and(|v| v.cmp_precedence(&version).is_gt())
        {
            return Ok((version, tag.to_owned()));
        }
    }
    let version = legacy?;
    let tag = format!("v{version}");
    Ok((version, tag))
}

fn archive_url(tag: &str, file: &str) -> String {
    format!("https://github.com/{REPO}/releases/download/{tag}/{file}")
}

// 保留旧程序的文件句柄。即使等待确认时有另一个进程换了文件，也不能提交旧的候选版本。
fn unchanged(original: &std::fs::File, path: &Path) -> Result<bool> {
    let before = original.metadata()?;
    let after = std::fs::metadata(path)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if before.dev() != after.dev() || before.ino() != after.ino() {
            return Ok(false);
        }
    }
    Ok(before.len() == after.len() && before.modified()? == after.modified()?)
}
pub fn run(check: bool, yes: bool, json: bool) -> Result<()> {
    let path = std::env::current_exe()?;
    let bundled = managed(&path);
    if !check && bundled {
        anyhow::bail!(
            "此 cx 由完整包管理，请通过 SuperConnectX 的「检查更新」升级，免安装版请整包替换"
        )
    }
    if !check && !enabled() {
        anyhow::bail!("构建未内置升级公钥，请从 https://github.com/{REPO}/releases 手动安装")
    }
    // 检查允许并发。安装从第一次查询前即互斥，覆盖下载、确认、验签、替换全过程。
    let original = if check {
        None
    } else {
        let file = std::fs::File::open(&path)?;
        file.try_lock().map_err(|_| anyhow!("当前程序正在升级"))?;
        Some(file)
    };
    let target = suffix()?;
    let here = Version::parse(VERSION)?;
    let client = Client::builder()
        .https_only(true)
        .user_agent(concat!("SuperConnectX-cx/", env!("CARGO_PKG_VERSION")))
        .connect_timeout(Duration::from_secs(10))
        .timeout(Duration::from_secs(120))
        .build()?;
    let indexed = client
        .get(index_url(REPO))
        .timeout(Duration::from_secs(4))
        .send()
        .ok()
        .and_then(|response| read_download(response, INDEX_LIMIT).ok())
        .and_then(|data| index_candidate(&data, &here));
    let (next, tag) = choose_release(legacy_release(&client, &here, target), indexed)?;
    let summary = json!({"current":VERSION,"latest":next.to_string(),"available":next!=here,"managed":bundled,"repository":REPO,"signedUpdates":enabled()});
    if next == here || check {
        return output(
            json,
            summary,
            if here == next {
                format!("cx {VERSION}，未发现更高的兼容发行版")
            } else {
                format!("cx {VERSION} → {next} · {REPO}")
            },
        );
    }
    if !yes {
        ensure!(
            !json && io::stdin().is_terminal() && io::stderr().is_terminal(),
            "非交互升级需要 --yes，检查可用 --check"
        );
        eprint!("升级 {} 到 {next}，来源 {REPO} [y/N] ", path.display());
        let mut answer = String::new();
        io::stdin().read_line(&mut answer)?;
        if !matches!(answer.trim().to_ascii_lowercase().as_str(), "y" | "yes") {
            return Ok(());
        }
    }
    let file = format!("SuperConnectX-v{next}-{target}");
    let url = archive_url(&tag, &file);
    let signature = fetch(&client, &format!("{url}.sig"), 4096)?;
    let archive = fetch(&client, &url, MAX)?;
    verify(KEY, &signature, &archive, &file, &next.to_string())?;
    let dir = tempfile::tempdir()?;
    let new = dir.path().join(if cfg!(windows) { "cx.exe" } else { "cx" });
    let mut out = std::fs::File::create(&new)?;
    unpack(&archive, cfg!(windows), &mut out)?;
    out.sync_all()?;
    drop(out);
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&new, std::fs::Permissions::from_mode(0o755))?;
    }
    let original = original.context("缺少升级锁")?;
    ensure!(
        unchanged(&original, &path)?,
        "安装路径已被修改，请重新检查更新"
    );
    self_replace::self_replace(&new).context("替换失败，请检查安装目录写权限")?;
    output(
        json,
        json!({"installed":next.to_string(),"path":path}),
        format!("已升级到 cx {next}"),
    )
}
#[cfg(test)]
mod tests {
    use super::*;
    #[cfg(unix)]
    #[test]
    fn linked_cli_preserves_its_installation_type() {
        use std::{fs, os::unix::fs::symlink};

        let dir = tempfile::tempdir().unwrap();
        let bin = dir.path().join("bin");
        let app = dir.path().join("SuperConnectX.app/Contents/MacOS");
        fs::create_dir(&bin).unwrap();
        fs::create_dir_all(&app).unwrap();
        fs::write(app.join("cx"), []).unwrap();
        fs::write(dir.path().join("standalone"), []).unwrap();
        symlink("../SuperConnectX.app/Contents/MacOS/cx", bin.join("cx")).unwrap();
        symlink("../standalone", bin.join("independent")).unwrap();
        assert!(managed(&bin.join("cx")));
        assert!(!managed(&bin.join("independent")));
    }

    #[test]
    fn no_desktop_substitution_or_unsigned_release() {
        let cur = Version::parse("2.0.0").unwrap();
        let mut row = json!({"draft":false,"prerelease":false,"tag_name":"v2.1.0","assets":[{"name":"SuperConnectX-v2.1.0-linux-x64.deb","size":1}]});
        let suffix = "linux-x64-cli.tar.gz";
        assert_eq!(select(&[row.clone()], &cur, suffix).unwrap(), cur);
        row["assets"][0]["name"] = json!(format!("SuperConnectX-v2.1.0-{suffix}"));
        assert!(select(&[row.clone()], &cur, suffix).is_err());
        row["assets"]
            .as_array_mut()
            .unwrap()
            .push(json!({"name":format!("SuperConnectX-v2.1.0-{suffix}.sig")}));
        assert_eq!(select(&[row], &cur, suffix).unwrap().to_string(), "2.1.0");
        assert!(managed(Path::new(
            "/Applications/SuperConnectX.app/Contents/MacOS/cx"
        )));
    }
    #[test]
    fn fallback_rejects_wrong_sources_and_prereleases() {
        let text = format!(
            r#"href="https://github.com/{REPO}/releases/tag/v3.0.0" href="https://github.com/{REPO}/releases/tag/v2.1.1-2" href="https://github.com/other/repo/releases/tag/v4.0.0" href="https://github.com/{REPO}/releases/tag/v2.1.0""#
        );
        assert_eq!(
            scx_core::releases::feed_versions(REPO, &text, &Version::parse("2.0.0").unwrap()),
            [Version::parse("2.1.0").unwrap()]
        );
    }

    #[test]
    fn joint_release_uses_its_tag_for_the_signed_cli_archive() {
        let here = Version::parse("2.0.0").unwrap();
        let index = br#"{"stable":{"version":"2.1.0","releaseTag":"v1.2.17"}}"#;
        let (version, tag) = choose_release(
            Err(anyhow!("API unavailable")),
            index_candidate(index, &here),
        )
        .unwrap();
        let file = format!("SuperConnectX-v{version}-linux-x64-cli.tar.gz");
        assert!(archive_url(&tag, &file)
            .ends_with("/v1.2.17/SuperConnectX-v2.1.0-linux-x64-cli.tar.gz"));
        let newer = Version::parse("2.2.0").unwrap();
        assert_eq!(
            choose_release(Ok(newer.clone()), index_candidate(index, &here)).unwrap(),
            (newer, "v2.2.0".into())
        );
    }
    #[test]
    fn verifies_real_release_signature_before_unpacking() {
        // 由发布脚本和一次性密钥生成。只保留测试公钥、签名和不含可执行代码的微型 tar。
        let f: Value = serde_json::from_str(include_str!("../tests/signature.json")).unwrap();
        let key = f["key"].as_str().unwrap();
        let sig = f["sig"].as_str().unwrap().as_bytes();
        let mut archive = STANDARD.decode(f["archive"].as_str().unwrap()).unwrap();
        let file = "SuperConnectX-v99.0.0-darwin-arm64-cli.tar.gz";
        let version = "99.0.0";
        verify(key, sig, &archive, file, version).unwrap();
        let mut body = Vec::new();
        unpack(&archive, false, &mut body).unwrap();
        assert_eq!(body, b"scx signature fixture");
        assert!(verify(key, sig, &archive, file, "99.0.1").is_err());
        assert!(verify(key, sig, &archive, "other.tar.gz", version).is_err());
        assert!(verify("", sig, &archive, file, version).is_err());
        archive[1] ^= 1;
        assert!(verify(key, sig, &archive, file, version).is_err());
    }

    #[test]
    fn stale_updater_cannot_replace_a_new_installer() {
        let d = tempfile::tempdir().unwrap();
        let path = d.path().join("fixture");
        std::fs::write(&path, "old").unwrap();
        let handle = std::fs::File::open(&path).unwrap();
        assert!(unchanged(&handle, &path).unwrap());
        std::fs::rename(&path, d.path().join("old")).unwrap();
        std::fs::write(&path, "new version").unwrap();
        assert!(!unchanged(&handle, &path).unwrap());
    }

    #[test]
    fn rejects_wrong_archive_members() {
        for names in [vec!["cx.exe"], vec!["extra"], vec!["cx.exe", "extra"]] {
            let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
            for name in &names {
                zip.start_file(*name, zip::write::SimpleFileOptions::default())
                    .unwrap();
                zip.write_all(b"test").unwrap()
            }
            let bytes = zip.finish().unwrap().into_inner();
            assert_eq!(
                unpack(&bytes, true, &mut vec![]).is_ok(),
                names == ["cx.exe"]
            );
        }
    }
}
