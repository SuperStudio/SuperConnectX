//! 将完整包里的 cx 接入终端。Mac 仅在正式安装目录中创建用户链接，Windows 由安装器调用。
#[cfg(any(unix, windows))]
use std::{io, path::Path};

#[cfg(target_os = "macos")]
pub fn register_mac(home: &Path) {
    let Ok(exe) = std::env::current_exe().and_then(std::fs::canonicalize) else {
        return;
    };
    let paths = std::env::var_os("PATH").unwrap_or_default();
    let mut dirs: Vec<_> = std::env::split_paths(&paths)
        .filter(|p| p.is_absolute())
        .collect();
    dirs.extend(["/usr/local/bin".into(), "/opt/homebrew/bin".into()]);
    // 命令入口可选，即使安装目录只读也不能阻塞桌面启动。
    if let Err(e) = mac_link(&exe, home, Path::new("/Applications"), &dirs) {
        eprintln!("未能创建 cx 命令入口，仍可从应用包直接运行：{e}");
    }
}

#[cfg(unix)]
fn mac_link(
    exe: &Path,
    home: &Path,
    applications: &Path,
    path: &[std::path::PathBuf],
) -> io::Result<()> {
    use std::{
        fs,
        os::unix::fs::{symlink, PermissionsExt},
    };
    // 排除开发目录、下载目录、只读挂载的 DMG 和 App Translocation 临时目录。
    let Some(bundle) = exe.ancestors().nth(3) else {
        return Ok(());
    };
    let local_apps = home.join("Applications");
    if !(bundle.parent() == Some(applications) || bundle.parent() == Some(&local_apps))
        || !bundle
            .file_name()
            .is_some_and(|s| s.eq_ignore_ascii_case("superconnectx.app"))
        || !exe.ends_with("Contents/MacOS/superconnectx")
    {
        return Ok(());
    }
    let target = exe.with_file_name("cx");
    let meta = fs::symlink_metadata(&target)?;
    if !meta.is_file() || meta.permissions().mode() & 0o111 == 0 {
        return Ok(());
    }
    let local = home.join(".local/bin");
    let bin = home.join("bin");
    // Finder 的 PATH 往往比登录终端短，额外检查常用命令目录。保留已有命令和失效链接。
    if path
        .iter()
        .chain([&local, &bin])
        .any(|dir| fs::symlink_metadata(dir.join("cx")).is_ok())
    {
        return Ok(());
    }
    let destination = if path.contains(&bin) && !path.contains(&local) {
        bin
    } else {
        local
    };
    // 仅在用户自己的目录中落盘，避免跟随 .local 或 bin 跳到其他安装位置。
    for part in destination.ancestors().take_while(|p| *p != home) {
        if part.is_symlink() {
            return Ok(());
        }
    }
    fs::create_dir_all(&destination)?;
    match symlink(target, destination.join("cx")) {
        Err(e) if e.kind() == io::ErrorKind::AlreadyExists => Ok(()),
        result => result,
    }
}

// Finder 的环境变量不能代表终端。只有用户主动选择菜单并在系统对话框确认后才追加配置。
#[cfg(target_os = "macos")]
pub fn enable_mac(app: tauri::AppHandle) -> Result<(), String> {
    use tauri::Manager;
    use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};
    let home = app.path().home_dir().map_err(crate::err)?;
    register_mac(&home);
    let cx = std::env::current_exe()
        .and_then(std::fs::canonicalize)
        .map_err(crate::err)?
        .with_file_name("cx");
    if !cx.is_file() {
        return Err("请先将完整的 SuperConnectX.app 放入应用程序目录".into());
    }
    let folder = [".local/bin", "bin"]
        .into_iter()
        .find(|d| {
            home.join(d)
                .join("cx")
                .canonicalize()
                .is_ok_and(|target| target == cx)
        })
        .ok_or("未找到指向此应用的 cx 链接。请检查应用安装位置和已有的同名命令。")?;
    let shell = std::env::var_os("SHELL").unwrap_or_default();
    let profile = match Path::new(&shell).file_name().and_then(|s| s.to_str()) {
        Some("zsh") if std::env::var_os("ZDOTDIR").is_none_or(|dir| Path::new(&dir) == home) => {
            ".zshrc"
        }
        Some("bash") => [".bash_profile", ".bash_login", ".profile"]
            .into_iter()
            .find(|name| home.join(name).exists())
            .unwrap_or(".profile"),
        _ => return Err(format!("请将 ~/{folder} 加入当前终端的 PATH")),
    };
    let accepted = app.dialog().message(format!("将 ~/{folder} 加到终端 PATH 末尾？\n仅在 ~/{profile} 末尾追加一段配置。新开终端后可使用 cx，不影响已有同名命令的优先级。"))
        .title("启用 cx 命令").buttons(MessageDialogButtons::OkCancel).blocking_show();
    if accepted {
        append_profile(&home.join(profile), folder)
            .map_err(|e| format!("无法更新 ~/{profile}，{e}"))?;
        app.dialog()
            .message("请新开终端，执行 cx -v 验证。")
            .title("cx 已配置")
            .show(|_| {});
    }
    Ok(())
}

#[cfg(unix)]
fn append_profile(file: &Path, folder: &str) -> io::Result<()> {
    use std::{
        fs::OpenOptions,
        io::{Read, Write},
        os::unix::fs::OpenOptionsExt,
    };
    if !matches!(folder, ".local/bin" | "bin") {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    let mut handle = OpenOptions::new()
        .create(true)
        .read(true)
        .append(true)
        .mode(0o600)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(file)?;
    if !handle.metadata()?.is_file() {
        return Err(io::ErrorKind::InvalidData.into());
    }
    handle.try_lock().map_err(io::Error::from)?;
    let line = format!(
        r#"case ":$PATH:" in *":$HOME/{folder}:"*) ;; *) export PATH="${{PATH:+$PATH:}}$HOME/{folder}" ;; esac"#
    );
    let mut current = Vec::new();
    handle.read_to_end(&mut current)?;
    if !current.split(|c| *c == b'\n').any(|s| s == line.as_bytes()) {
        handle.write_all(format!("\n# SuperConnectX cx\n{line}\n").as_bytes())?;
    }
    Ok(())
}

// PATH 可能包含变量、引号、尾斜杠和超过 1024 字符的内容。只改自己的整项。
#[cfg(any(windows, test))]
fn windows_path(current: &str, dir: &str, install: bool, owned: bool) -> Option<String> {
    if dir.is_empty() || dir.contains([';', '"', '%', '\0']) || current.contains('\0') {
        return None;
    }
    let same = |item: &str| {
        item.trim()
            .trim_matches('"')
            .trim_end_matches(['\\', '/'])
            .eq_ignore_ascii_case(dir)
    };
    if install {
        if current.split(';').any(same) {
            return None;
        }
        let sep = if current.is_empty() || current.ends_with(';') {
            ""
        } else {
            ";"
        };
        let result = format!("{current}{sep}{dir}");
        return (result.encode_utf16().count() < 32767).then_some(result);
    }
    if !owned {
        return None;
    }
    let mut parts: Vec<_> = current.split(';').collect();
    let pos = parts.iter().rposition(|s| *s == dir)?;
    parts.remove(pos);
    Some(parts.join(";"))
}

#[cfg(windows)]
pub fn installer_action() -> Option<i32> {
    let mut args = std::env::args_os().skip(1);
    let install = match args.next()?.to_str()? {
        "--scx-install-cx-path" => true,
        "--scx-uninstall-cx-path" => false,
        _ => return None,
    };
    if args.next().is_some() {
        return Some(1);
    }
    let result = std::env::current_exe().and_then(|path| {
        let dir = path.parent().ok_or(io::ErrorKind::InvalidInput)?;
        if install && !dir.join("cx.exe").is_file() {
            return Err(io::ErrorKind::NotFound.into());
        }
        let user = winreg::RegKey::predef(winreg::enums::HKEY_CURRENT_USER);
        change_registry(&user, dir, install)
    });
    Some(match result {
        Ok(true) => 0,
        Ok(false) => 2,
        Err(_) => 1,
    })
}

#[cfg(windows)]
fn change_registry(user: &winreg::RegKey, dir: &Path, install: bool) -> io::Result<bool> {
    use winreg::{
        enums::{REG_EXPAND_SZ, REG_SZ},
        types::{FromRegValue, ToRegValue},
    };
    let dir = dir.to_str().ok_or(io::ErrorKind::InvalidInput)?;
    let (environment, _) = user.create_subkey("Environment")?;
    let (state, _) = user.create_subkey(r"Software\SuperStudio\SuperConnectX")?;
    const OWNER: &str = "CxPathAddedByInstaller";
    let owned = state.get_value::<String, _>(OWNER).is_ok_and(|s| s == dir);
    let (current, kind) = match environment.get_raw_value("Path") {
        Ok(value) if matches!(value.vtype, REG_SZ | REG_EXPAND_SZ) => {
            let value_text = std::ffi::OsString::from_reg_value(&value)?
                .into_string()
                .map_err(|_| io::ErrorKind::InvalidData)?;
            (value_text, value.vtype)
        }
        Err(e) if e.kind() == io::ErrorKind::NotFound => (String::new(), REG_EXPAND_SZ),
        _ => return Err(io::ErrorKind::InvalidData.into()),
    };
    let next = windows_path(&current, dir, install, owned);
    if let Some(ref updated) = next {
        let mut value = updated.to_reg_value();
        value.vtype = kind;
        environment.set_raw_value("Path", &value)?;
        if install {
            state.set_value(OWNER, &dir)?;
        }
    }
    if !install && owned {
        state.delete_value(OWNER)?;
    }
    Ok(next.is_some())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(unix)]
    fn fixture_bundle(base: &Path) -> std::path::PathBuf {
        use std::os::unix::fs::PermissionsExt;
        let dir = base.join("SuperConnectX.app/Contents/MacOS");
        std::fs::create_dir_all(&dir).unwrap();
        let target = dir.join("cx");
        std::fs::write(&target, b"fixture").unwrap();
        std::fs::set_permissions(&target, std::fs::Permissions::from_mode(0o755)).unwrap();
        dir.join("superconnectx")
    }

    #[cfg(unix)]
    #[test]
    fn mac_link_uses_home_and_preserves_existing_commands() {
        use std::fs;
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path().join("home");
        let apps = dir.path().join("Applications");
        let exe = fixture_bundle(&apps);
        let link = home.join(".local/bin/cx");
        for _ in 0..2 {
            mac_link(&exe, &home, &apps, &[]).unwrap();
            assert_eq!(fs::read_link(&link).unwrap(), exe.with_file_name("cx"));
        }
        fs::remove_file(&link).unwrap();
        fs::write(&link, b"user").unwrap();
        mac_link(&exe, &home, &apps, &[]).unwrap();
        assert_eq!(fs::read(&link).unwrap(), b"user");
        fs::remove_file(&link).unwrap();
        std::os::unix::fs::symlink("missing", &link).unwrap();
        mac_link(&exe, &home, &apps, &[]).unwrap();
        assert_eq!(fs::read_link(&link).unwrap(), Path::new("missing"));
    }

    #[cfg(unix)]
    #[test]
    fn mac_skips_transient_bundles_and_other_commands() {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path().join("home");
        let apps = dir.path().join("Applications");
        let exe = fixture_bundle(&dir.path().join("Volumes"));
        mac_link(&exe, &home, &apps, &[]).unwrap();
        assert!(!home.exists());
        let exe = fixture_bundle(&home.join("Applications"));
        let other = dir.path().join("tools");
        std::fs::create_dir(&other).unwrap();
        std::fs::write(other.join("cx"), b"user").unwrap();
        mac_link(&exe, &home, &apps, &[other]).unwrap();
        assert!(!home.join(".local").exists());
        mac_link(&exe, &home, &apps, &[home.join("bin")]).unwrap();
        assert!(home.join("bin/cx").is_symlink());
    }

    #[cfg(unix)]
    #[test]
    fn mac_never_follows_a_redirected_bin_directory() {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path().join("home");
        let apps = dir.path().join("Applications");
        let exe = fixture_bundle(&apps);
        std::fs::create_dir_all(home.join(".local")).unwrap();
        std::os::unix::fs::symlink(&apps, home.join(".local/bin")).unwrap();
        mac_link(&exe, &home, &apps, &[]).unwrap();
        assert!(!apps.join("cx").exists());
    }

    #[cfg(unix)]
    #[test]
    fn profile_requires_a_regular_file_and_is_idempotent() {
        let tmp = tempfile::tempdir().unwrap();
        let profile = tmp.path().join(".zshrc");
        let link = tmp.path().join("redirect");
        std::fs::write(&profile, b"# saved").unwrap();
        std::os::unix::fs::symlink(&profile, &link).unwrap();
        assert!(append_profile(&link, ".local/bin").is_err());
        assert!(append_profile(&profile, "untrusted").is_err());
        append_profile(&profile, ".local/bin").unwrap();
        append_profile(&profile, ".local/bin").unwrap();
        let script = std::fs::read_to_string(&profile).unwrap();
        assert!(script.starts_with("# saved\n"));
        assert_eq!(script.matches("# SuperConnectX cx").count(), 1);
        // 只读取临时样本，不加载用户的启动文件。已有 PATH 的顺序和空格必须保留。
        let output = std::process::Command::new("/bin/sh")
            .env_clear()
            .env("HOME", tmp.path())
            .env("PATH", "/my apps/bin:/bin")
            .arg("-c")
            .arg(r#". "$1"; . "$1"; printf '%s' "$PATH""#)
            .arg("test")
            .arg(&profile)
            .output()
            .unwrap();
        assert!(output.status.success());
        assert_eq!(
            String::from_utf8(output.stdout).unwrap(),
            format!("/my apps/bin:/bin:{}/.local/bin", tmp.path().display())
        );
    }

    #[test]
    fn path_change_preserves_other_entries_and_ownership() {
        let dir = r"C:\程序\SuperConnectX";
        let before = format!(
            r"%USERPROFILE%\bin;{};C:\程序\SuperConnectX-old",
            r"D:\tools;".repeat(300)
        );
        let after = windows_path(&before, dir, true, false).unwrap();
        assert_eq!(after, format!("{before};{dir}"));
        assert!(windows_path(&after, dir, true, true).is_none());
        assert!(windows_path(&after, dir, false, false).is_none());
        assert_eq!(windows_path(&after, dir, false, true), Some(before));
        assert!(windows_path(r#""c:\程序\SUPERCONNECTX\""#, dir, true, false).is_none());
        assert!(windows_path("", r"C:\a;b", true, false).is_none());
        assert!(windows_path(&"x".repeat(32760), dir, true, false).is_none());
    }

    #[cfg(windows)]
    #[test]
    fn installer_only_changes_its_own_path_entry() {
        use winreg::{
            enums::{HKEY_CURRENT_USER, REG_EXPAND_SZ},
            types::ToRegValue,
            RegKey,
        };
        // 只在测试专有子键中模拟 HKCU，不写开发机或 CI 用户的真实环境变量。
        let user = RegKey::predef(HKEY_CURRENT_USER);
        let key = format!(r"Software\SuperConnectX-Test-{}", std::process::id());
        let (root, _) = user.create_subkey(&key).unwrap();
        let (env, _) = root.create_subkey("Environment").unwrap();
        let old = r"%USERPROFILE%\bin;D:\工具";
        let mut original = old.to_reg_value();
        original.vtype = REG_EXPAND_SZ;
        env.set_raw_value("Path", &original).unwrap();
        let dir = Path::new(r"C:\Apps\SuperConnectX");
        assert!(change_registry(&root, dir, true).unwrap());
        assert!(!change_registry(&root, dir, true).unwrap());
        assert_eq!(env.get_raw_value("Path").unwrap().vtype, REG_EXPAND_SZ);
        assert!(change_registry(&root, dir, false).unwrap());
        assert_eq!(env.get_value::<String, _>("Path").unwrap(), old);
        env.set_value("Path", &dir.as_os_str()).unwrap();
        assert!(!change_registry(&root, dir, true).unwrap());
        assert!(!change_registry(&root, dir, false).unwrap());
        assert_eq!(
            env.get_value::<String, _>("Path").unwrap(),
            dir.to_str().unwrap()
        );
        drop(env);
        drop(root);
        user.delete_subkey_all(&key).unwrap();
    }
}
