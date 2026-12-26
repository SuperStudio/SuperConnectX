//! 命令组和命令共用一个原子文件，避免删除组或导入时留下孤立命令。
use crate::{
    err,
    profiles::{bounded, directory, import, local_rows, save},
};
use serde::Deserialize;
use std::{
    collections::{HashMap, HashSet},
    fs::File,
    path::Path,
    sync::Mutex,
};
use tauri::AppHandle;
use tauri_plugin_dialog::DialogExt;

pub(crate) static LOCK: Mutex<()> = Mutex::new(());
type Result<T> = std::result::Result<T, String>;

use scx_core::commands::{Book, Group, Preset};
#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "camelCase")]
pub enum Change {
    List,
    Import,
    Local,
    AddGroup {
        group: Group,
    },
    EditGroup {
        group: Group,
    },
    DeleteGroup {
        id: u32,
    },
    Add {
        command: Preset,
    },
    Edit {
        command: Preset,
    },
    Delete {
        id: u32,
    },
    ReplaceRows {
        #[serde(rename = "groupId")]
        group_id: u32,
        expected: Vec<Preset>,
        rows: Vec<Preset>,
    },
}
fn next(ids: impl Iterator<Item = u32>) -> Result<u32> {
    ids.max()
        .unwrap_or_default()
        .checked_add(1)
        .ok_or_else(|| "编号已耗尽".into())
}
pub(crate) trait ImportBook {
    fn merge_rows(
        &mut self,
        source_groups: Vec<serde_json::Value>,
        source_commands: Vec<serde_json::Value>,
    ) -> Result<()>;
    fn merge(&mut self, path: &Path, local: bool) -> Result<()>;
}
impl ImportBook for Book {
    fn merge(&mut self, path: &Path, local: bool) -> Result<()> {
        // Electron 本机存储的文件名和字段名都与 ZIP 不同。先读齐两个文件再归并。
        let (source_groups, source_commands) = if local {
            (
                local_rows(path, "cmdGroups.json", "groups")?,
                local_rows(path, "commands.json", "commands")?,
            )
        } else {
            (import(path, "commandGroups")?, import(path, "commands")?)
        };
        self.merge_rows(source_groups, source_commands)
    }
    fn merge_rows(
        &mut self,
        source_groups: Vec<serde_json::Value>,
        source_commands: Vec<serde_json::Value>,
    ) -> Result<()> {
        // 旧库编号只在导出包内有效，按协议和组名映射到本地编号。
        let mut groups: HashMap<_, _> = self
            .groups
            .iter()
            .map(|g| {
                (
                    (g.connection_type.clone(), g.name.trim().to_owned()),
                    g.group_id,
                )
            })
            .collect();
        let mut mapping = HashMap::new();
        let mut gid = next(self.groups.iter().map(|g| g.group_id))? as u64;
        for row in source_groups {
            let mut g: Group = serde_json::from_value(row).map_err(err)?;
            let old = g.group_id;
            let key = (g.connection_type.clone(), g.name.trim().to_owned());
            let id = if let Some(&id) = groups.get(&key) {
                id
            } else {
                let id = gid.try_into().map_err(err)?;
                gid += 1;
                g.group_id = id;
                groups.insert(key, id);
                self.groups.push(g);
                id
            };
            if old == 0 || mapping.insert(old, id).is_some() {
                return Err("导入的命令组编号无效".into());
            }
        }
        let mut seen: HashSet<_> = self
            .commands
            .iter()
            .map(|c| {
                (
                    c.group_id,
                    c.name.clone(),
                    c.command.clone(),
                    c.hex_mode,
                    c.append_newline,
                    c.append_crc,
                )
            })
            .collect();
        let mut id = next(self.commands.iter().map(|c| c.id))? as u64;
        for row in source_commands {
            let mut c: Preset = serde_json::from_value(row).map_err(err)?;
            c.group_id = *mapping.get(&c.group_id).ok_or("导入的命令缺少对应命令组")?;
            if seen.insert((
                c.group_id,
                c.name.clone(),
                c.command.clone(),
                c.hex_mode,
                c.append_newline,
                c.append_crc,
            )) {
                c.id = id.try_into().map_err(err)?;
                id += 1;
                self.commands.push(c)
            }
        }
        Ok(())
    }
}
// 持有共享库锁 → 对比该组快照 → 校验编号、分配新编号 → 交给 update 统一校验并原子写盘。
// 只比较目标组，其他协议或其他组在 CLI 中更新不应阻塞这次编辑。
fn replace_rows(
    book: &mut Book,
    group_id: u32,
    expected: Vec<Preset>,
    mut rows: Vec<Preset>,
) -> Result<()> {
    if !book.groups.iter().any(|group| group.group_id == group_id) {
        return Err("命令组已删除".into());
    }
    let mut saved: Vec<_> = book
        .commands
        .iter()
        .filter(|row| row.group_id == group_id)
        .collect();
    saved.sort_by_key(|row| row.seq_num);
    if serde_json::to_value(&saved).map_err(err)? != serde_json::to_value(expected).map_err(err)? {
        return Err("命令组已变更，请刷新后重新编辑".into());
    }
    let mut ids: HashSet<_> = saved.iter().map(|row| row.id).collect();
    let mut max_id = book
        .commands
        .iter()
        .map(|row| row.id)
        .max()
        .unwrap_or_default();
    for row in &mut rows {
        if row.group_id != group_id || (row.id != 0 && !ids.remove(&row.id)) {
            return Err("命令编号重复或不属于当前组".into());
        }
        if row.id == 0 {
            max_id = max_id.checked_add(1).ok_or("编号已耗尽")?;
            row.id = max_id;
        }
    }
    book.commands.retain(|row| row.group_id != group_id);
    book.commands.extend(rows);
    Ok(())
}

fn update(path: &Path, change: Change, source: Option<&Path>) -> Result<Book> {
    let _guard = LOCK.lock().map_err(err)?;
    let _library = scx_core::storage::lock(path.parent().ok_or("缺少配置目录")?, "library.lock")?;
    let mut book: Book = match File::open(path) {
        Ok(f) => serde_json::from_slice(&bounded(f)?).map_err(err)?,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Book::default(),
        Err(e) => return Err(err(e)),
    };
    book.validate()?;
    match change {
        Change::List => return Ok(book),
        Change::Import | Change::Local => {
            let count = (book.groups.len(), book.commands.len());
            book.merge(
                source.ok_or("未选择导入来源")?,
                matches!(change, Change::Local),
            )?;
            if count == (book.groups.len(), book.commands.len()) {
                return Ok(book);
            }
        }
        Change::AddGroup { mut group } => {
            group.group_id = next(book.groups.iter().map(|g| g.group_id))?;
            book.groups.push(group)
        }
        Change::EditGroup { group } => {
            let old = book
                .groups
                .iter_mut()
                .find(|g| g.group_id == group.group_id)
                .ok_or("命令组已删除")?;
            *old = group
        }
        Change::DeleteGroup { id } => {
            book.groups.retain(|g| g.group_id != id);
            book.commands.retain(|c| c.group_id != id)
        }
        Change::Add { mut command } => {
            command.id = next(book.commands.iter().map(|c| c.id))?;
            book.commands.push(command)
        }
        Change::Edit { command } => {
            let old = book
                .commands
                .iter_mut()
                .find(|c| c.id == command.id)
                .ok_or("命令已删除")?;
            *old = command
        }
        Change::ReplaceRows {
            group_id,
            expected,
            rows,
        } => replace_rows(&mut book, group_id, expected, rows)?,
        Change::Delete { id } => book.commands.retain(|c| c.id != id),
    }
    book.validate()?;
    save(path, &book)?;
    Ok(book)
}

#[tauri::command]
pub async fn command_book(app: AppHandle, change: Change) -> Result<Book> {
    tauri::async_runtime::spawn_blocking(move || {
        let dir = directory(&app)?;
        let source = if matches!(change, Change::Import) {
            Some(if crate::is_smoke() {
                dir.join("fixture.zip")
            } else {
                app.dialog()
                    .file()
                    .add_filter("命令组和预设命令", &["zip"])
                    .blocking_pick_file()
                    .ok_or("已取消导入")?
                    .into_path()
                    .map_err(err)?
            })
        } else if matches!(change, Change::Local) {
            Some(crate::desktop_ui::legacy_dir(&app)?)
        } else {
            None
        };
        update(&dir.join("commands.json"), change, source.as_deref())
    })
    .await
    .map_err(err)?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn replace_group_is_atomic_and_rejects_stale_or_foreign_rows() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("target.json");
        let row = |id, group| serde_json::json!({"id":id,"groupId":group,"name":"名称","command":"AT","seqNum":id});
        let original = serde_json::json!({
            "groups":[{"groupId":1,"name":"A","connectionType":"com"},{"groupId":2,"name":"B","connectionType":"ssh"}],
            "commands":[row(1,1),row(2,1),row(3,2)]
        });
        std::fs::write(&path, original.to_string()).unwrap();
        let change = |rows| {
            serde_json::from_value::<Change>(serde_json::json!({
                "action":"replaceRows", "groupId":1, "expected":[row(1,1),row(2,1)], "rows":rows
            }))
            .unwrap()
        };
        let before = std::fs::read(&path).unwrap();
        for rows in [
            vec![row(1, 1), row(1, 1)],
            vec![row(1, 1), row(3, 1)],
            vec![row(1, 2)],
        ] {
            assert!(update(&path, change(rows), None).is_err());
            assert_eq!(std::fs::read(&path).unwrap(), before);
        }
        let book = update(&path, change(vec![row(2, 1), row(0, 1), row(1, 1)]), None).unwrap();
        assert_eq!(
            book.commands.iter().map(|c| c.id).collect::<Vec<_>>(),
            [3, 2, 4, 1]
        );
        let saved = std::fs::read(&path).unwrap();
        assert!(update(&path, change(vec![]), None).is_err());
        assert_eq!(std::fs::read(&path).unwrap(), saved);
    }

    #[test]
    fn upstream_331_import_merges_by_protocol_and_name_without_overwriting_first_group() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("target.json");
        std::fs::write(&path, r#"{"groups":[{"groupId":1,"name":"首组","connectionType":"com"},{"groupId":2,"name":"已有","connectionType":"com"}],"commands":[{"id":1,"groupId":1,"name":"保留","command":"A"}]}"#).unwrap();
        std::fs::write(tmp.path().join("cmdGroups.json"), r#"{"groups":[{"groupId":1,"name":"已有","connectionType":"com"},{"groupId":2,"name":"新增","connectionType":"com"},{"groupId":3,"name":"已有","connectionType":"ssh"}]}"#).unwrap();
        std::fs::write(tmp.path().join("commands.json"), r#"{"commands":[{"groupId":1,"name":"合并","command":"B"},{"groupId":2,"name":"新增","command":"C"},{"groupId":3,"name":"协议隔离","command":"D"}]}"#).unwrap();
        for _ in 0..2 {
            let b = update(&path, Change::Local, Some(tmp.path())).unwrap();
            assert_eq!(b.groups.len(), 4);
            assert_eq!(b.commands.len(), 4);
            assert_eq!(b.serial_group("首组").unwrap()[0].command, "A");
            assert_eq!(b.serial_group("已有").unwrap()[0].command, "B");
            assert_eq!(b.serial_group("新增").unwrap()[0].command, "C");
            assert_eq!(b.commands[3].group_id, b.groups[3].group_id);
        }
    }

    #[test]
    fn malformed_legacy_book_preserves_target() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("target.json");
        let before = r#"{"groups":[],"commands":[]}"#;
        std::fs::write(&path, before).unwrap();
        std::fs::write(
            tmp.path().join("cmdGroups.json"),
            r#"{"groups":[{"groupId":1,"name":"串口","connectionType":"com"}]}"#,
        )
        .unwrap();
        for source in [
            "bad",
            r#"{"commands":[{"groupId":2,"command":"AT","name":"测试"}]}"#,
        ] {
            std::fs::write(tmp.path().join("commands.json"), source).unwrap();
            assert!(update(&path, Change::Local, Some(tmp.path())).is_err());
            assert_eq!(std::fs::read_to_string(&path).unwrap(), before);
        }
    }
    #[test]
    fn cascade_and_reject_invalid_writes() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("commands.json");
        let apply = |change| update(&path, change, None);
        let group = || Change::AddGroup {
            group: Group {
                group_id: 0,
                name: "调试".into(),
                connection_type: "com".into(),
            },
        };
        apply(group()).unwrap();
        assert!(apply(group()).is_err());
        let add = |group_id| Change::Add {
            command: Preset {
                id: 0,
                group_id,
                name: "".into(),
                command: "".into(),
                delay: 0,
                seq_num: 1,
                hex_mode: Some(true),
                append_newline: Some(false),
                append_crc: Some(true),
            },
        };
        assert!(apply(add(2)).is_err());
        apply(add(1)).unwrap();
        let saved = apply(Change::List).unwrap();
        assert_eq!(saved.commands.len(), 1);
        let preset = &saved.commands[0];
        assert_eq!(preset.hex_mode, Some(true));
        assert_eq!(preset.append_newline, Some(false));
        assert_eq!(preset.append_crc, Some(true));
        assert!(apply(Change::DeleteGroup { id: 1 })
            .unwrap()
            .commands
            .is_empty());
        std::fs::write(&path, "bad").unwrap();
        assert!(apply(group()).is_err());
        assert_eq!(std::fs::read_to_string(path).unwrap(), "bad");
    }
}
