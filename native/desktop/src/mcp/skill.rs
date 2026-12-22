//! MCP 内置技能文件安装。
use super::Result;
use crate::{err, is_smoke, measure_idle, profiles};
use serde_json::{json, Value};
use std::{fs, path::Path};
use tauri::AppHandle;

// 只安装编译时内置的文档。现有的用户自定义技能不能被覆盖。
fn skill_files() -> [(&'static str, &'static str); 5] {
    [
        (
            "SKILL.md",
            include_str!("../../../../resources/mcp/skill/SKILL.md"),
        ),
        (
            "INSTALL.md",
            include_str!("../../../../resources/mcp/skill/INSTALL.md"),
        ),
        (
            "agents/openai.yaml",
            include_str!("../../../../resources/mcp/skill/agents/openai.yaml"),
        ),
        (
            "references/tools.md",
            include_str!("../../../../resources/mcp/skill/references/tools.md"),
        ),
        (
            "references/safety.md",
            include_str!("../../../../resources/mcp/skill/references/safety.md"),
        ),
    ]
}

// 目标已存在时仅接受全部文件与当前内置内容逐字节一致，绝不覆盖用户自定义文件。
fn install_files(base: &Path, path: &Path) -> Result<()> {
    if path.symlink_metadata().is_ok() {
        if !skill_files()
            .iter()
            .all(|(file, content)| fs::read_to_string(path.join(file)).is_ok_and(|s| s == *content))
        {
            return Err(format!("已有不同版本的技能，未覆盖 {}", path.display()));
        }
        return Ok(());
    }
    // 先写同一父目录下的临时目录，再整体 rename 到目标路径，避免半成品目录对外可见。
    fs::create_dir_all(base).map_err(err)?;
    let tmp = tempfile::tempdir_in(base).map_err(err)?;
    for (file, content) in skill_files() {
        let to = tmp.path().join(file);
        fs::create_dir_all(to.parent().unwrap()).map_err(err)?;
        fs::write(to, content).map_err(err)?;
    }
    fs::rename(tmp.path(), path).map_err(err)?;
    Ok(())
}

pub(super) fn skill(home: &Path, install: bool) -> Result<Vec<Value>> {
    let mut targets = vec![];
    for id in ["agents", "codex"] {
        let base = home.join(format!(".{id}/skills"));
        let path = base.join("superconnectx-mcp");
        if install {
            install_files(&base, &path)?;
        }
        targets.push(json!({"id":id,"path":path}));
    }
    Ok(targets)
}

pub(super) async fn command(app: AppHandle, install: bool) -> Result<Vec<Value>> {
    use tauri::Manager;
    let home = if is_smoke() || measure_idle() {
        profiles::directory(&app)?
    } else {
        app.path().home_dir().map_err(err)?
    };
    tauri::async_runtime::spawn_blocking(move || skill(&home, install))
        .await
        .map_err(err)?
}
