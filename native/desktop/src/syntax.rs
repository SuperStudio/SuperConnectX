//! 串口日志和规则预览共用 Rust 正则。只匹配当前视口批次，不让设备文本触发 WebView 回溯。
use regex::RegexBuilder;
use serde::{Deserialize, Serialize};

#[derive(Deserialize, Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Group {
    id: u32,
    name: String,
    #[serde(default)]
    sub_rules: Vec<Rule>,
    #[serde(default)]
    preview_text: String,
}

#[derive(Deserialize, Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Rule {
    #[serde(default)]
    id: Option<u32>,
    match_type: String,
    pattern: String,
    #[serde(default)]
    case_sensitive: bool,
    #[serde(default)]
    foreground: Option<String>,
    #[serde(default)]
    background: Option<String>,
    #[serde(default)]
    bold: bool,
    #[serde(default)]
    italic: bool,
    #[serde(default)]
    underline: bool,
}

fn valid_color(color: &str) -> bool {
    color.is_empty()
        || (matches!(color.len(), 4 | 5 | 7 | 9)
            && color.starts_with('#')
            && color[1..].bytes().all(|c| c.is_ascii_hexdigit()))
}
impl Rule {
    fn valid(&self) -> bool {
        matches!(self.match_type.as_str(), "keyword" | "regex")
            && self.pattern.len() <= 2048
            && self.foreground.as_deref().is_none_or(valid_color)
            && self.background.as_deref().is_none_or(valid_color)
    }
}
pub fn valid(groups: &[Group]) -> bool {
    let mut ids = std::collections::HashSet::new();
    groups.len() <= 64
        && groups.iter().all(|g| {
            ids.insert(g.id)
                && g.name.len() <= 256
                && g.preview_text.len() <= 131072
                && g.sub_rules.len() <= 64
                && g.sub_rules.iter().all(Rule::valid)
        })
}

// 返回行、规则和左闭右开 UTF-16 区间。每个规则从上次结束处累计，避免反复计算行首至命中点。
type Matches = Vec<[usize; 4]>;
fn ranges(rules: &[Rule], lines: &[String]) -> Result<Matches, String> {
    if rules.len() > 64
        || !rules.iter().all(Rule::valid)
        || lines.len() > 512
        || lines.iter().map(String::len).sum::<usize>() > 1024 * 1024
    {
        return Err("高亮规则或文本超出限制".into());
    }
    let mut hits = vec![];
    for (i, rule) in rules.iter().enumerate() {
        let source = if rule.match_type == "keyword" {
            rule.pattern
                .split(',')
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(regex::escape)
                .collect::<Vec<_>>()
                .join("|")
        } else {
            rule.pattern.clone()
        };
        if source.trim().is_empty() {
            continue;
        }
        let re = RegexBuilder::new(&source)
            .case_insensitive(!rule.case_sensitive)
            .size_limit(1 << 20)
            .build()
            .map_err(|_| format!("第 {} 条高亮规则无效或过于复杂", i + 1))?;
        for (line, text) in lines.iter().enumerate() {
            let (mut previous, mut units) = (0, 0);
            for m in re.find_iter(text).filter(|m| !m.is_empty()) {
                let from = units + text[previous..m.start()].encode_utf16().count();
                units = from + m.as_str().encode_utf16().count();
                previous = m.end();
                hits.push([line, i, from, units]);
                if hits.len() == 16384 {
                    return Ok(hits);
                }
            }
        }
    }
    Ok(hits)
}
#[tauri::command]
pub async fn syntax_matches(rules: Vec<Rule>, lines: Vec<String>) -> Result<Matches, String> {
    tauri::async_runtime::spawn_blocking(move || ranges(&rules, &lines))
        .await
        .map_err(crate::err)?
}

#[test]
fn syntax_respects_utf16_and_limits() {
    let mut group: Group =
        serde_json::from_value(serde_json::json!({"id":1,"name":"日志","subRules":[
            {"matchType":"keyword","pattern":"x+y, 设备","foreground":"#fa3"},
            {"matchType":"regex","pattern":"[0-9]+"}
        ]}))
        .unwrap();
    let text = ["🚀X+y设备 42".into()];
    assert_eq!(
        ranges(&group.sub_rules, &text).unwrap(),
        vec![[0, 0, 2, 5], [0, 0, 5, 7], [0, 1, 8, 10]]
    );
    group.sub_rules[1].pattern = "[".into();
    assert!(ranges(&group.sub_rules, &text).is_err());
    group.sub_rules[1].foreground = Some("red;background:url(a)".into());
    assert!(!valid(&[group]));
}
