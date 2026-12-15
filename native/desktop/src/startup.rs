//! 兼容 Electron 的启动参数。测试进程不继承本机覆盖值，端口覆盖也不落盘。
use std::path::PathBuf;
#[derive(Default)]
pub struct Startup {
    pub dir: Option<PathBuf>,
    pub port: Option<u16>,
    instance: u32,
}
fn parse(
    args: impl Iterator<Item = String>,
    env: impl Fn(&str) -> Option<String>,
) -> Result<Startup, String> {
    let args: Vec<_> = args.collect();
    let option = |prefix: &str, key: &str| {
        args.iter()
            .find_map(|v| v.strip_prefix(prefix).map(str::to_owned))
            .or_else(|| env(key))
            .filter(|s| !s.is_empty())
    };
    let port = option("--mcp-port=", "SCX_MCP_PORT")
        .map(|s| {
            s.parse::<u16>()
                .ok()
                .filter(|n| *n >= 1024)
                .ok_or("MCP 端口应为 1024 至 65535")
        })
        .transpose()?;
    let instance = option("--instance-index=", "SCX_INSTANCE_INDEX")
        .map(|s| s.parse().map_err(|_| "实例编号应为非负整数"))
        .transpose()?
        .unwrap_or(0);
    let dir = env("SCX_USER_DATA_DIR")
        .filter(|v| !v.is_empty())
        .map(PathBuf::from);
    if dir.as_ref().is_some_and(|p| !p.is_absolute()) {
        return Err("SCX_USER_DATA_DIR 需要绝对路径".into());
    }
    Ok(Startup {
        port,
        instance,
        dir,
    })
}

pub fn options() -> &'static Startup {
    static START: std::sync::OnceLock<Startup> = std::sync::OnceLock::new();
    START.get_or_init(|| {
        if crate::is_smoke() || crate::measure_idle() {
            return Startup::default();
        }
        parse(
            std::env::args_os()
                .skip(1)
                .filter_map(|v| v.into_string().ok()),
            |key| std::env::var(key).ok(),
        )
        .unwrap_or_else(|error| {
            eprintln!("{error}");
            std::process::exit(2)
        })
    })
}
impl Startup {
    pub fn configure(&self, config: &mut tauri::Config) {
        if self.dir.is_none() && self.instance == 0 {
            return;
        }
        // WebView 独立保存布局、历史与缓存，业务配置仍由同目录的多个实例共享。
        use std::hash::{Hash, Hasher};
        let mut hash = std::collections::hash_map::DefaultHasher::new();
        self.dir.hash(&mut hash);
        let id = ((hash.finish() as u128) << 64) | self.instance as u128;
        for window in &mut config.app.windows {
            window.data_directory = Some(format!("instances/{id:032x}").into());
            window.profile_identifier = Some(id.to_be_bytes());
        }
    }
}
#[test]
fn overrides() {
    let env = |_: &str| None;
    let s = parse(
        ["--instance-index=2".into(), "--mcp-port=32401".into()].into_iter(),
        |k| (k == "SCX_MCP_PORT").then(|| "2345".into()),
    )
    .unwrap();
    assert_eq!(s.port, Some(32401));
    assert_eq!(s.instance, 2);
    assert_eq!(
        parse(std::iter::empty(), |k| (k == "SCX_MCP_PORT")
            .then(|| "32181".into()))
        .unwrap()
        .port,
        Some(32181)
    );
    for arg in ["--mcp-port=0", "--mcp-port=65536", "--instance-index=-1"] {
        assert!(parse(std::iter::once(arg.into()), env).is_err())
    }
    assert!(parse(std::iter::empty(), |k| (k == "SCX_USER_DATA_DIR")
        .then(|| "relative".into()))
    .is_err());
}
