//! 两种入口共用升级通道判断，必须完整匹配产物名。带 -cli 的附件不能当成桌面包。
use semver::Version;
use serde_json::{json, Value};

pub const INDEX_LIMIT: u64 = 64 * 1024;

pub fn index_url(repo: &str) -> String {
    format!("https://raw.githubusercontent.com/{repo}/updates/rust.json")
}

// 联合发行的标签用 Electron 版本，独立发行的标签必须对应本次 Rust 版本。
// 只接受规范化的版本标签，避免从索引或界面传入任意下载路径。
pub fn valid_tag(tag: &str, version: &Version) -> bool {
    tag.strip_prefix('v')
        .and_then(|value| Version::parse(value).ok())
        .is_some_and(|v| {
            v.build.is_empty()
                && tag == format!("v{v}")
                && (v.major == 1 || (v.major == 2 && v == *version))
        })
}

pub fn index_candidate(index: &[u8], current: &Version) -> Option<Value> {
    let index: Value = serde_json::from_slice(index).ok()?;
    let mut best: Option<(Version, Value)> = None;
    for channel in ["stable", "preview"] {
        let entry = &index[channel];
        let Some(version) = entry["version"]
            .as_str()
            .and_then(|v| Version::parse(v).ok())
        else {
            continue;
        };
        let Some(tag) = entry["releaseTag"].as_str() else {
            continue;
        };
        if !accepts(current, &version)
            || !version.build.is_empty()
            || version.pre.is_empty() != (channel == "stable")
            || !valid_tag(tag, &version)
        {
            continue;
        }
        if best
            .as_ref()
            .is_none_or(|(v, _)| version.cmp_precedence(v).is_gt())
        {
            best = Some((
                version.clone(),
                json!({
                    "version":version.to_string(), "releaseTag":tag,
                    "releaseNotes":entry["releaseNotes"].as_str(), "releaseDate":entry["releaseDate"].as_str()
                }),
            ));
        }
    }
    best.map(|(_, entry)| entry)
}

// 索引尚未建立、不可用或落后时，独立的 2.x Release 仍可提供更新。
pub fn prefer_index(indexed: &Value, legacy: &Value) -> bool {
    let version = |value: &Value| {
        value["version"]
            .as_str()
            .and_then(|v| Version::parse(v).ok())
    };
    version(indexed)
        .is_some_and(|v| version(legacy).is_none_or(|old| v.cmp_precedence(&old).is_ge()))
}

pub fn select(rows: &[Value], current: &Version, target: &str) -> Result<Value, String> {
    let mut best = None;
    for row in rows {
        if row["draft"] != false || (current.pre.is_empty() && row["prerelease"] != false) {
            continue;
        }
        let Some(tag) = row["tag_name"].as_str().and_then(|s| s.strip_prefix('v')) else {
            continue;
        };
        let Ok(v) = Version::parse(tag) else { continue };
        if !accepts(current, &v) {
            continue;
        }
        let name = format!("SuperConnectX-v{v}-{target}");
        if !row["assets"].as_array().is_some_and(|a| {
            a.iter()
                .any(|f| f["name"] == name && f["size"].as_u64().unwrap_or(0) > 0)
        }) {
            continue;
        }
        if best
            .as_ref()
            .is_none_or(|(version, _)| v.cmp_precedence(version).is_gt())
        {
            best = Some((v, row))
        }
    }
    Ok(match best {
        Some((v, r)) => {
            json!({"version":v.to_string(),"releaseNotes":r["body"],"releaseDate":r["published_at"]})
        }
        None => json!({"version":current.to_string()}),
    })
}

// API、限流回退与直接下载必须遵守同一规则，防止绕过更新检查跨主版本安装。
pub fn accepts(current: &Version, next: &Version) -> bool {
    current.major == 2
        && next.major == current.major
        && next.cmp_precedence(current).is_gt()
        && (!current.pre.is_empty() || next.pre.is_empty())
}

// 发布订阅只能提供候选版本。只认本仓库链接，绝不直接跟随 feed 中的下载地址。
pub fn feed_versions(repo: &str, text: &str, current: &Version) -> Vec<Version> {
    let prefix = format!("href=\"https://github.com/{repo}/releases/tag/v");
    let mut tags = text
        .split(&prefix)
        .skip(1)
        .filter_map(|s| {
            s.split_once('"')
                .and_then(|(tag, _)| Version::parse(tag).ok())
        })
        .filter(|v| accepts(current, v))
        .collect::<Vec<_>>();
    tags.sort_by(|a, b| b.cmp_precedence(a));
    tags.dedup();
    tags
}

#[test]
fn preview_upgrades_to_stable_once_for_desktop_and_cli() {
    let preview = Version::parse("2.0.0-11").unwrap();
    let stable = Version::parse("2.0.0").unwrap();
    let index = br#"{"stable":{"version":"2.0.0","releaseTag":"v2.0.0"},"preview":{"version":"2.0.0-11","releaseTag":"v2.0.0-11"}}"#;
    assert_eq!(
        index_candidate(index, &preview).unwrap()["version"],
        "2.0.0"
    );
    assert!(index_candidate(index, &stable).is_none());
    for target in ["darwin-arm64.dmg", "darwin-arm64-cli.tar.gz"] {
        let rows = [
            json!({"draft":false, "prerelease":false, "tag_name":"v2.0.0",
            "assets":[{"name":format!("SuperConnectX-v2.0.0-{target}"),"size":1}]}),
        ];
        assert_eq!(select(&rows, &preview, target).unwrap()["version"], "2.0.0");
    }
    assert!(!accepts(&stable, &Version::parse("2.0.1-1").unwrap()));
}

#[test]
fn joint_release_index_preserves_independent_versions_and_channels() {
    let current = Version::parse("2.0.0").unwrap();
    let preview = Version::parse("2.0.0-12").unwrap();
    let index = br#"{"stable":{"version":"2.0.1","releaseTag":"v1.2.17"},"preview":{"version":"2.1.0-2","releaseTag":"v1.2.18"}}"#;
    assert_eq!(
        index_candidate(index, &current).unwrap()["releaseTag"],
        "v1.2.17"
    );
    let candidate = index_candidate(index, &preview).unwrap();
    assert_eq!(candidate["version"], "2.1.0-2");
    assert!(prefer_index(&candidate, &json!({"version":"2.1.0-1"})));
    assert!(prefer_index(&candidate, &json!({"version":"2.1.0-2"})));
    assert!(!prefer_index(&candidate, &json!({"version":"2.1.0"})));
    assert!(index_candidate(b"unavailable", &current).is_none());
    for (tag, version) in [
        ("v2.1.1", "2.1.0"),
        ("v1.2.17/../x", "2.1.0"),
        ("v1.2.17", "2.1.0-2"),
        ("v1.2.17", "2.0.0"),
    ] {
        let bytes =
            serde_json::to_vec(&json!({"stable":{"version":version,"releaseTag":tag}})).unwrap();
        assert!(
            index_candidate(&bytes, &current).is_none(),
            "{tag} {version}"
        );
    }
}
