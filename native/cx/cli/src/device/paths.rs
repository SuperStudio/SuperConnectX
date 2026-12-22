//! 配置目录与用户数据目录的唯一解析入口。
use crate::invalid;
use anyhow::Result;
use std::path::PathBuf;

pub fn paths(root: Option<PathBuf>) -> Result<(PathBuf, PathBuf)> {
    if let Some(dir) = root {
        return Ok((dir.clone(), dir.join("userdata")));
    }
    let base =
        dirs::config_dir().ok_or_else(|| invalid("无法确定配置目录，请提供 --config-dir"))?;
    Ok((
        base.join("superconnectx.superstudio"),
        base.join("superconnectx/userdata"),
    ))
}
