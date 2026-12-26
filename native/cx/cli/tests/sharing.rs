//! 真实 cx 进程发现桌面 RX 共享。全部使用临时配置和虚构端口，不打开串口。
use scx_core::local::{runtime, Share};
use serde_json::Value;
use std::process::Command;

#[test]
fn desktop_session_can_preview_and_send_exact_bytes_without_reopening() {
    let config = tempfile::tempdir().unwrap();
    let other = tempfile::tempdir().unwrap();
    let (outbox, rx) = std::sync::mpsc::channel();
    let share = Share::start(
        &runtime(config.path(), true).unwrap(),
        "simulated",
        Default::default(),
        move |_| {
            let tx = outbox.clone();
            Ok(Box::new(move |frame| {
                tx.send(frame).unwrap();
                Ok(4)
            }))
        },
    )
    .unwrap();
    let id = share.id();
    let run = |args: &[&str], expected: i32| {
        let out = Command::new(env!("CARGO_BIN_EXE_cx"))
            .arg("--config-dir")
            .arg(config.path())
            .args(args)
            .output()
            .unwrap();
        assert_eq!(out.status.code(), Some(expected), "{:?}", out);
        out.stdout
    };
    let rows: Value = serde_json::from_slice(&run(&["ps", "--json"], 0)).unwrap();
    assert_eq!(rows[0]["owner"], "desktop");
    assert_eq!(rows[0]["id"], id);
    assert_eq!(rows[0]["target"], "simulated");
    let isolated = Command::new(env!("CARGO_BIN_EXE_cx"))
        .arg("--config-dir")
        .arg(other.path())
        .args(["ps", "--json"])
        .output()
        .unwrap();
    assert!(isolated.status.success());
    assert_eq!(
        serde_json::from_slice::<Value>(&isolated.stdout).unwrap(),
        serde_json::json!([])
    );
    share.receive(b"one\n");
    run(&["close", id], 4);
    let preview: Value = serde_json::from_slice(&run(
        &["send", "--session", id, "AT", "--dry-run", "--json"],
        0,
    ))
    .unwrap();
    assert_eq!(preview["hex"], "41 54 0D 0A");
    assert!(rx.try_recv().is_err());
    run(&["send", "--session", id, "AT", "--no-wait"], 0);
    assert_eq!(rx.try_recv().unwrap(), b"AT\r\n");
    run(&["send", "--session", id, "00 FF", "--hex", "--no-wait"], 0);
    assert_eq!(rx.try_recv().unwrap(), vec![0, 255]);
    assert!(rx.try_recv().is_err());
    share.receive(&[0, 255, 128]);
    let row: Value =
        serde_json::from_slice(&run(&["logs", id, "--tail", "1", "--json"], 0)).unwrap();
    assert_eq!(row["base64"], "AP+A");
    assert_eq!(row["next"], 7);
    assert_eq!(row["lost"], 0);
    // 写入和关闭请求均不得把命令正文追加到接收窗口。
    assert_eq!(run(&["logs", id], 0), b"one\n\x00\xff\x80");
}

#[test]
fn agent_examples_parse_and_offline_samples_run_without_a_profile() {
    let dir = tempfile::tempdir().unwrap();
    let run = |args: &[&str]| {
        let out = Command::new(env!("CARGO_BIN_EXE_cx"))
            .arg("--config-dir")
            .arg(dir.path())
            .args(args)
            .output()
            .unwrap();
        assert!(out.status.success(), "{:?}", out);
        serde_json::from_slice::<Value>(&out.stdout).unwrap()
    };
    let guide = run(&["guide", "agent", "--json"]);
    assert_eq!(guide["guideVersion"], 1);
    let mut checked = 0;
    for step in guide["workflow"].as_array().unwrap() {
        let args: Vec<_> = step["argv"]
            .as_array()
            .unwrap()
            .iter()
            .skip(1)
            .map(|x| x.as_str().unwrap())
            .collect();
        // 只执行已知离线入口，示例若误改为实发会先被这里拦住。
        if step["access"] == "offline" {
            assert!(
                matches!(args[0], "capabilities" | "schema")
                    || args == ["log-template", "--json"]
                    || (args[0] == "send" && args.contains(&"--dry-run"))
            );
            let result = run(&args);
            if args[0] == "log-template" {
                assert_eq!(result["version"], 1);
                assert!(result["formats"].as_array().is_some_and(|v| !v.is_empty()));
            }
            checked += 1;
        }
    }
    assert_eq!(checked, 4);
    assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 0);
}
