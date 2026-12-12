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
        if v.major < 2
            || (current.pre.is_empty() && !v.pre.is_empty())
            || v.cmp_precedence(current).is_le()
        {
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
