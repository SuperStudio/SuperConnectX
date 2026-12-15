//! 外部配置先转换成 ZIP 导入层认识的内存数据。文件选择、加锁、快照和回滚由 maintenance 负责。
use crate::{err, profiles::bounded};
use serde_json::{json, Value};
use std::{fs::File, path::Path};
type Result<T> = std::result::Result<T, String>;

fn read(path: &Path) -> Result<Value> {
    let bytes = bounded(File::open(path).map_err(err)?)?;
    serde_json::from_slice(bytes.strip_prefix(&[239, 187, 191]).unwrap_or(&bytes)).map_err(err)
}

#[test]
fn supercom_merge() {
    let input = json!({"advanced_send":[{"ProjectName":" AT ","Commands":r#"[{"Order":2,"Command":"B","Delay":"50"},{"Order":1,"Command":"A"}]"#}],
        "highlight_rule":[{"RuleName":"颜色","RuleSetString":r##"[{"RuleValue":"\d+","Foreground":"#FFAABBCC"}]"##}]});
    let mut settings = json!({"syntaxRuleGroups":[{"id":7,"name":"颜色","previewText":"旧"}]});
    let rows = supercom(input.clone(), &mut settings).unwrap();
    assert_eq!(rows["commands"][0]["command"], "A");
    assert_eq!(rows["commands"][1]["delay"], 50);
    assert_eq!(settings["syntaxRuleGroups"][0]["id"], 7);
    let rule = &settings["syntaxRuleGroups"][0]["subRules"][0];
    assert_eq!(rule["foreground"], "#AABBCC");
    assert_eq!(rule["pattern"], r"\d+");
    let tmp = tempfile::tempdir().unwrap();
    for _ in 0..2 {
        let data =
            crate::config_zip::merge_input(tmp.path(), rows.clone(), settings.clone()).unwrap();
        assert_eq!(
            data["commands.json"]["commands"].as_array().unwrap().len(),
            2
        );
        crate::profiles::save(&tmp.path().join("commands.json"), &data["commands.json"]).unwrap();
    }
    assert!(supercom(json!({"advanced_send":[{"Commands":"bad"}]}), &mut settings).is_err());
}

#[test]
fn backup_rejects_credentials_and_invalid_history() {
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path();
    assert!(backup(path).is_err());
    std::fs::write(
        path.join("command-history.json"),
        r#"{"com":["AT"],"ssh":["secret"]}"#,
    )
    .unwrap();
    std::fs::write(
        path.join("log-filter.json"),
        r#"{"pattern":"OK","panelWidth":260,"token":"secret"}"#,
    )
    .unwrap();
    let (_, ui) = backup(path).unwrap();
    assert_eq!(ui["scx.sent.serial"][0], "AT");
    assert_eq!(ui["scx.logFilter"]["panelWidth"], 260);
    assert!(!ui.to_string().contains("secret"));
    std::fs::write(path.join("command-history.json"), "{").unwrap();
    assert!(backup(path).is_err());
}

fn array(value: &Value) -> Vec<Value> {
    if let Some(rows) = value.as_array() {
        return rows.clone();
    }
    let text = value.as_str().unwrap_or_default();
    // SuperCom 有些版本把正则中的 \d 直接写进内层 JSON。仅在标准解析失败时补转义。
    serde_json::from_str(text)
        .or_else(|_| {
            let re = regex::Regex::new(r#"\\([^"\\/bfnrtu])"#).unwrap();
            serde_json::from_str(&re.replace_all(text, r"\\$1"))
        })
        .unwrap_or_default()
}
fn number(v: &Value) -> u32 {
    v.as_u64()
        .and_then(|n| n.try_into().ok())
        .or_else(|| v.as_str()?.parse().ok())
        .unwrap_or(0)
}
fn supercom(input: Value, settings: &mut Value) -> Result<Value> {
    let mut data = json!({});
    let mut groups = vec![];
    let mut commands = vec![];
    for project in array(&input["advanced_send"]) {
        let name = project["ProjectName"].as_str().unwrap_or("").trim();
        let mut rows = array(&project["Commands"]);
        if name.is_empty() || rows.is_empty() {
            continue;
        }
        let id = groups.len() + 1;
        groups.push(json!({"groupId":id,"connectionType":"com","name":name}));
        rows.sort_by_key(|c| number(&c["Order"]));
        for (i, c) in rows.iter().enumerate() {
            let label = c["Name"]
                .as_str()
                .filter(|s| !s.is_empty())
                .map(str::to_owned)
                .unwrap_or_else(|| format!("命令{}", i + 1));
            commands.push(json!({"groupId":id,"name":label,"command":c["Command"].as_str().unwrap_or(""),"delay":number(&c["Delay"]),"seqNum":i+1}));
        }
    }
    if !groups.is_empty() {
        data["commandGroups"] = json!(groups);
        data["commands"] = json!(commands);
    }
    let mut changed = false;
    let mut syntax = array(&settings["syntaxRuleGroups"]);
    let mut gid = syntax.iter().map(|g| number(&g["id"])).max().unwrap_or(0);
    let mut rid = syntax
        .iter()
        .flat_map(|g| array(&g["subRules"]))
        .map(|r| number(&r["id"]))
        .max()
        .unwrap_or(0);
    for (i, group) in array(&input["highlight_rule"]).iter().enumerate() {
        let label = group["RuleName"]
            .as_str()
            .filter(|s| !s.is_empty())
            .map(str::to_owned)
            .unwrap_or_else(|| format!("导入规则组 {}", i + 1));
        let mut rules = vec![];
        for row in array(&group["RuleSetString"]) {
            let mut color = row["Foreground"].as_str().unwrap_or("#FF4444").to_owned();
            if color.starts_with('#') && color.len() == 9 && color.is_ascii() {
                color.replace_range(1..3, "");
            }
            rid = rid.checked_add(1).ok_or("高亮编号耗尽")?;
            rules.push(json!({"id":rid,"matchType":if row["RuleType"]==1{"keyword"}else{"regex"},"foreground":color,
                "pattern":row["RuleValue"].as_str().unwrap_or(""),"bold":row["Bold"]==true,"italic":row["Italic"]==true,
                "caseSensitive":false,"background":"","underline":false}));
        }
        if rules.is_empty() {
            continue;
        }
        let target = if let Some(existing) = syntax.iter_mut().find(|g| g["name"] == label) {
            existing
        } else {
            gid = gid.checked_add(1).ok_or("高亮组编号耗尽")?;
            syntax.push(json!({"name":label,"id":gid,"previewText":""}));
            syntax.last_mut().unwrap()
        };
        target["subRules"] = json!(rules);
        if let Some(text) = group["PreviewText"].as_str().filter(|s| !s.is_empty()) {
            target["previewText"] = json!(text);
        }
        changed = true;
        if syntax.len() > 64 {
            return Err("高亮规则组超过 64 个".into());
        }
    }
    if changed {
        let rules: Vec<crate::syntax::Group> =
            serde_json::from_value(json!(syntax)).map_err(err)?;
        if !crate::syntax::valid(&rules) {
            return Err("高亮规则无效或过多".into());
        }
        // 同名组保留 ID，调用方直接保存当前设置，避免触发旧版波特率迁移。
        settings["syntaxRuleGroups"] = Value::Array(syntax);
    }
    if data == json!({}) && !changed {
        return Err("没有可导入的 SuperCom 项目".into());
    }
    Ok(data)
}

fn backup(dir: &Path) -> Result<(Value, Value)> {
    let mut input = json!({});
    let mut ui = json!({});
    // 旧版日期目录只读取已知普通文件，拒绝链接和任意路径，不接收连接凭据。
    for (file, key, field) in [
        ("connections", "connections", "connections"),
        ("cmdGroups", "commandGroups", "groups"),
        ("commands", "commands", "commands"),
        ("settings", "settings", ""),
        ("com-settings", "comPorts", ""),
        ("command-history", "", ""),
        ("log-filter", "", ""),
        ("shortcuts", "", ""),
    ] {
        let path = dir.join(format!("{file}.json"));
        if !path.try_exists().map_err(err)? {
            continue;
        }
        if !path.symlink_metadata().map_err(err)?.is_file() {
            return Err("备份条目必须为普通文件".into());
        }
        let v = read(&path)?;
        match file {
            "command-history" => {
                for (old, new) in [
                    ("com", "serial"),
                    ("serial", "serial"),
                    ("tcp", "tcp"),
                    ("udp", "udp"),
                ] {
                    if let Some(items) = v.get(old) {
                        ui[format!("scx.sent.{new}")] = items.clone();
                    }
                }
            }
            "log-filter" => {
                ui["scx.logFilter"] = json!({"pattern":v["pattern"].as_str().unwrap_or(""),"panelWidth":v["panelWidth"].as_u64().unwrap_or(360).clamp(100,4096)})
            }
            "shortcuts" => {
                if let Some(items) = v.get("shortcuts") {
                    ui["scx.shortcuts"] = items.clone();
                }
            }
            _ => {
                input[key] = if field.is_empty() || v.is_array() {
                    v
                } else {
                    v[field].clone()
                }
            }
        }
    }
    if input == json!({}) && ui == json!({}) {
        return Err("未找到旧版配置文件".into());
    }
    Ok((input, ui))
}

pub fn convert(dir: &Path, path: &Path, mut settings: Value, folder: bool) -> Result<Value> {
    let original = settings.clone();
    let (input, ui) = if folder {
        backup(path)?
    } else {
        (supercom(read(path)?, &mut settings)?, json!({}))
    };
    let mut result = if input == json!({}) {
        json!({})
    } else {
        crate::config_zip::merge_input(dir, input, settings.clone())?
    };
    if settings != original {
        result["settings.json"] = settings;
    }
    if result == json!({}) && ui == json!({}) {
        return Err("无有效配置".into());
    }
    result["ui"] = ui;
    Ok(result)
}
