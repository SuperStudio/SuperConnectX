//! 构建信息在编译时固定。发布流水线可用 SOURCE_DATE_EPOCH 复现实验，不依赖目标机的 git。
use chrono::{DateTime, Utc};
use std::{env, process::Command};
fn output(cmd: &str, args: &[&str]) -> Option<String> {
    let out = Command::new(cmd).args(args).output().ok()?;
    out.status
        .success()
        .then(|| String::from_utf8_lossy(&out.stdout).trim().to_owned())
}
fn main() {
    for name in [
        "SOURCE_DATE_EPOCH",
        "GITHUB_SHA",
        "GITHUB_REPOSITORY",
        "SCX_UPDATE_REPO",
        "SCX_UPDATER_PUBLIC_KEY",
    ] {
        println!("cargo:rerun-if-env-changed={name}");
    }
    for dir in [
        "src",
        "build.rs",
        "Cargo.toml",
        "../core/src",
        "../../log-engine/src",
        "../Cargo.lock",
    ] {
        println!("cargo:rerun-if-changed={dir}")
    }
    if let Some(git) = output("git", &["rev-parse", "--absolute-git-dir"]) {
        println!("cargo:rerun-if-changed={git}/HEAD");
        if let Some(branch) = output("git", &["symbolic-ref", "-q", "HEAD"]) {
            println!("cargo:rerun-if-changed={git}/{branch}")
        }
    }
    let time = env::var("SOURCE_DATE_EPOCH")
        .ok()
        .map(|v| {
            DateTime::from_timestamp(v.parse().expect("SOURCE_DATE_EPOCH 无效"), 0)
                .expect("编译时间越界")
        })
        .unwrap_or_else(Utc::now);
    let sha = env::var("GITHUB_SHA")
        .ok()
        .or_else(|| output("git", &["rev-parse", "HEAD"]))
        .filter(|s| s.len() >= 12 && s.bytes().all(|b| b.is_ascii_hexdigit()))
        .map(|s| s[..12].to_owned())
        .unwrap_or_else(|| "unknown".into());
    let rustc = output(&env::var("RUSTC").unwrap(), &["--version"]).unwrap_or_default();
    let source = env::var("SCX_UPDATE_REPO")
        .or_else(|_| env::var("GITHUB_REPOSITORY"))
        .unwrap_or_else(|_| "SuperStudio/SuperConnectX".into());
    assert!(
        source.split('/').count() == 2
            && source.split('/').all(|s| !s.is_empty()
                && !s.starts_with('.')
                && s.bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"-._".contains(&b))),
        "更新仓库无效"
    );
    println!("cargo:rustc-env=CX_TARGET={}", env::var("TARGET").unwrap());
    println!(
        "cargo:rustc-env=CX_BUILD_TIME={}",
        time.format("%Y-%m-%dT%H:%M:%SZ")
    );
    println!("cargo:rustc-env=CX_REVISION={sha}");
    println!("cargo:rustc-env=CX_RUSTC={rustc}");
    println!("cargo:rustc-env=CX_REPO={source}");
}
