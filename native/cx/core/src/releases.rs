//! 两种入口共用升级通道判断，必须完整匹配产物名。带 -cli 的附件不能当成桌面包。
use semver::Version;
use serde_json::{json, Value};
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
