//! 只在用户主动连接时提供系统授权。自动重连不能反复唤起管理员认证。
use crate::serial::driver::LINUX_ACCESS_DENIED;

fn offer_repair(
    path: &str,
    error: String,
    manual: bool,
    confirm: impl FnOnce() -> bool,
    repair: impl FnOnce() -> Result<(), String>,
) -> String {
    if !manual || error != LINUX_ACCESS_DENIED {
        return error;
    }
    let supported = path.strip_prefix("/dev/").is_some_and(|name| {
        ["ttyUSB", "ttyACM", "ttyAMA", "rfcomm", "ttyS"]
            .iter()
            .any(|prefix| {
                name.strip_prefix(prefix)
                    .is_some_and(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()))
            })
    });
    if !supported || !confirm() {
        return error;
    }
    // 认证期间设备可能被替换，必须由用户重新连接并再次核对串口身份。
    match repair() {
        Ok(()) => {
            "已刷新串口授权规则，请重新连接。如仍无权限，请重新插拔设备并检查本地登录会话".into()
        }
        Err(reason) => format!("{error}。{reason}"),
    }
}

#[cfg(target_os = "linux")]
pub fn explain(app: &tauri::AppHandle, path: &str, error: String, manual: bool) -> String {
    use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};
    offer_repair(
        path,
        error,
        manual,
        || {
            app.dialog().message("是否使用管理员权限安装系统 udev 规则？本机当前活动的桌面用户将获得 USB、蓝牙和板载串口的读写权限。规则在重启后仍生效。")
            .title("修复 Linux 串口权限")
            .buttons(MessageDialogButtons::OkCancel)
            .blocking_show()
        },
        || {
            // 脚本编译进程序，不从便携目录读取可替换的脚本，也不拼接设备名。
            let status = std::process::Command::new("/usr/bin/pkexec")
                .args([
                    "/bin/sh",
                    "-c",
                    include_str!("linux-serial.sh"),
                    "scx-serial",
                    "repair",
                ])
                .status()
                .map_err(|e| format!("无法启动 pkexec，请检查 polkit 安装：{e}"))?;
            match status.code() {
                Some(0) => Ok(()),
                Some(126) => Err("已取消授权".into()),
                Some(127) => Err("管理员授权失败，请检查 polkit 认证服务".into()),
                _ => Err("规则写入或刷新失败，请检查 udev 服务".into()),
            }
        },
    )
}

#[test]
fn serial_permission_repair() {
    for (path, error, manual) in [
        ("/dev/ttyUSB0", "busy", true),
        ("/dev/ttyACM1", LINUX_ACCESS_DENIED, false),
        ("/dev/pts/1", LINUX_ACCESS_DENIED, true),
        ("/dev/ttyS", LINUX_ACCESS_DENIED, true),
    ] {
        assert_eq!(
            offer_repair(path, error.into(), manual, || panic!(), || panic!()),
            error
        );
    }
    let denied = LINUX_ACCESS_DENIED;
    assert_eq!(
        offer_repair("/dev/ttyUSB0", denied.into(), true, || false, || panic!()),
        denied
    );
    for port in ["ttyUSB0", "ttyACM10", "ttyAMA1", "rfcomm0", "ttyS2"] {
        assert!(offer_repair(
            &format!("/dev/{port}"),
            denied.into(),
            true,
            || true,
            || Ok(())
        )
        .contains("请重新连接"));
    }
    assert!(offer_repair(
        "/dev/ttyUSB0",
        denied.into(),
        true,
        || true,
        || Err("授权失败".into())
    )
    .contains("授权失败"));
}
