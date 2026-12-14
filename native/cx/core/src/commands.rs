//! 命令组模型、校验和串口命令排序。命令文本可能包含敏感信息，列表中只显示名称。
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
type Result<T> = std::result::Result<T, String>;
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Group {
    #[serde(default)]
    pub group_id: u32,
    pub name: String,
    pub connection_type: String,
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Preset {
    #[serde(default)]
    pub id: u32,
    pub group_id: u32,
    pub name: String,
    pub command: String,
    #[serde(default)]
    pub delay: u32,
    #[serde(default)]
    pub seq_num: u32,
    // 缺省与显式关闭不同，旧预设需要在发送时继承。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hex_mode: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub append_newline: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub append_crc: Option<bool>,
}
#[derive(Serialize, Deserialize, Default)]
pub struct Book {
    pub groups: Vec<Group>,
    pub commands: Vec<Preset>,
}
impl Book {
    pub fn validate(&self) -> Result<()> {
        let mut ids = HashSet::new();
        let mut names = HashSet::new();
        for g in &self.groups {
            if g.group_id == 0
                || !ids.insert(g.group_id)
                || g.name.trim().is_empty()
                || !names.insert((&g.connection_type, g.name.trim()))
                || g.connection_type.trim().is_empty()
            {
                return Err("命令组名称重复或无效".into());
            }
        }
        let mut seen = HashSet::new();
        if self
            .commands
            .iter()
            .any(|c| c.id == 0 || !seen.insert(c.id) || !ids.contains(&c.group_id))
        {
            return Err("命令编号重复或所属组不存在".into());
        }
        Ok(())
    }

    pub fn serial_group(&self, name: &str) -> Result<Vec<&Preset>> {
        self.validate()?;
        let group = self
            .groups
            .iter()
            .find(|g| g.name == name && g.connection_type == "com")
            .ok_or("未找到串口命令组")?;
        let mut list: Vec<_> = self
            .commands
            .iter()
            .filter(|c| c.group_id == group.group_id && !c.command.trim().is_empty())
            .collect();
        list.sort_by_key(|c| c.seq_num);
        if list.is_empty() {
            return Err("命令组为空".into());
        }
        Ok(list)
    }
}
