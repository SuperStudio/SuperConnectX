//! 串口日志文件名模板与行时间戳格式化。
use chrono::{DateTime, Datelike, Local, Timelike};

pub(super) fn stamp() -> String {
    Local::now().format("%Y-%m-%d %H:%M:%S%.3f").to_string()
}

// 名称模板只生成单个文件名，不允许设备名或备注改变目录。随机后缀防止同秒重连覆盖。
pub(super) fn file_label(template: &str, port: &str, remark: &str, now: DateTime<Local>) -> String {
    // 同一个字段先匹配补零写法。端口和备注是用户文本，不能再次被当作模板展开。
    let port = port.rsplit(['/', '\\']).next().unwrap_or("serial");
    let millis = now.timestamp_subsec_millis();
    let tokens = [
        ("%C", port.to_owned()),
        ("%R", remark.to_owned()),
        ("%Y", now.year().to_string()),
        ("%MM", format!("{:02}", now.month())),
        ("%M", now.month().to_string()),
        ("%DD", format!("{:02}", now.day())),
        ("%D", now.day().to_string()),
        ("%hh", format!("{:02}", now.hour())),
        ("%h", now.hour().to_string()),
        ("%mm", format!("{:02}", now.minute())),
        ("%m", now.minute().to_string()),
        ("%ss", format!("{:02}", now.second())),
        ("%s", now.second().to_string()),
        ("%fff", format!("{millis:03}")),
        ("%f", millis.to_string()),
    ];
    let mut rest = template;
    let mut s = String::new();
    while let Some((prefix, suffix)) = rest.split_once('%') {
        s.push_str(prefix);
        if let Some((key, value)) = tokens.iter().find(|(key, _)| suffix.starts_with(&key[1..])) {
            s.push_str(value);
            rest = &suffix[key.len() - 1..];
        } else {
            s.push('%');
            rest = suffix;
        }
    }
    s.push_str(rest);
    let safe: String = s
        .chars()
        .take(48)
        .map(|c| {
            if c.is_alphanumeric() || matches!(c, '-' | '_' | '.' | '[' | ']' | ' ') {
                c
            } else {
                '_'
            }
        })
        .collect();
    if safe.is_empty() {
        "serial".into()
    } else {
        safe
    }
}
