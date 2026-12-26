use clap::{Args, Parser, Subcommand};
use std::{num::NonZeroU64, path::PathBuf, time::Duration};

#[derive(Parser)]
#[command(
    name = "cx",
    disable_version_flag = true,
    about = "SuperConnectX 串口、网络、桌面会话与日志工具",
    after_help = "使用指南  cx guide  |  AI  cx guide agent --json  |  cx 1 115200  |  cx send 1 AT --until OK  |  cx rec - -o demo.log  |  cx update --check"
)]
pub struct Cli {
    /// 版本、目标架构、构建时间及提交
    #[arg(short = 'v', long, visible_short_alias = 'V')]
    pub version: bool,
    /// 机器可读输出。连续结果每行一个 JSON
    #[arg(long, global = true)]
    pub json: bool,
    /// 结构化 JSON Lines，包含错误和多步汇总
    #[arg(long, global = true, conflicts_with = "json")]
    pub json_v2: bool,
    /// 禁止选择器和升级确认，不代表授权
    #[arg(long, global = true)]
    pub non_interactive: bool,
    /// 使用独立配置，不读取桌面端的默认目录
    #[arg(long, global = true, value_name = "DIR")]
    pub config_dir: Option<PathBuf>,
    #[command(subcommand)]
    pub command: Option<Action>,
}
// clap 在调试构建中为各选项保留临时值。将仪器、调试台和常规命令放在同级，
// 构造完一组即可释放其栈帧，避免父子命令同时占满 Windows 主线程栈。
// flatten 保持命令行只有一层，帮助、补全和 schema 仍使用原命令名称及顺序。
#[derive(Subcommand)]
pub enum Action {
    #[command(flatten)]
    Instruments(crate::instruments::Command),
    /// 显示版本、架构、编译时间、提交及编译器
    Version,
    #[command(flatten)]
    Bench(BenchCommand),
    #[command(flatten)]
    Core(CoreCommand),
}

#[derive(Subcommand)]
pub enum BenchCommand {
    /// 校验并执行 JSON 步骤，失败即停。--json-v2 输出逐步记录和汇总
    Script {
        #[command(flatten)]
        port: PortArgs,
        file: PathBuf,
        #[arg(long)]
        var: Vec<String>,
        /// 整份脚本的执行轮数，任一步失败不再重发
        #[arg(long, default_value = "1")]
        count: NonZeroU64,
        #[arg(long)]
        dry_run: bool,
    },
    /// 在本机 127.0.0.1 运行模拟设备。标准输出显示监听地址，Ctrl+C 停止
    Mock {
        file: PathBuf,
        #[arg(long, default_value = "0")]
        port: u16,
    },
    /// 定时运行 JSON 脚本，默认失败即停止
    Stress {
        #[command(flatten)]
        port: PortArgs,
        file: PathBuf,
        #[arg(long)]
        var: Vec<String>,
        #[arg(long,value_parser=duration)]
        duration: Duration,
        #[arg(long,value_parser=duration,default_value="1s")]
        interval: Duration,
        #[arg(long,value_parser=duration,default_value="60s")]
        report_every: Duration,
        #[arg(long)]
        continue_on_error: bool,
        #[arg(long)]
        dry_run: bool,
    },
    /// 录制原始通信，默认只接收。传入 --script 执行步骤并记录双向字节
    Capture {
        #[command(flatten)]
        port: PortArgs,
        #[arg(short, long)]
        output: PathBuf,
        #[arg(long, conflicts_with = "duration")]
        script: Option<PathBuf>,
        #[arg(long, requires = "script")]
        var: Vec<String>,
        #[arg(short='t',long,value_parser=duration)]
        duration: Option<Duration>,
    },
    /// 离线查看抓包。--script 输出可检查的脚本，绝不连接设备
    Replay {
        file: PathBuf,
        #[arg(long)]
        script: Option<PathBuf>,
        #[arg(long, default_value="1",value_parser=clap::value_parser!(u16).range(1..=1000))]
        speed: u16,
    },
    /// 离线拆帧，单字节长度域指示负载长度，位置从零计数
    Frame {
        hex: String,
        #[arg(long, default_value = "")]
        header: String,
        #[arg(long)]
        length_at: Option<usize>,
        #[arg(long)]
        little: bool,
        #[arg(long)]
        crc: Option<String>,
    },
    /// 离线生成 Modbus RTU 03/04 请求，可用 --reply 校验并解析回包
    Modbus {
        address: u8,
        start: u16,
        count: u16,
        #[arg(long, default_value = "3")]
        function: u8,
        #[arg(long)]
        reply: Option<String>,
    },
    /// 按行首时间合并静态日志，--compare 对比两份日志
    Trace {
        #[arg(required = true)]
        files: Vec<PathBuf>,
        #[arg(long)]
        compare: bool,
        #[arg(long, requires = "compare")]
        ignore_time: bool,
    },
    /// 分包原样发送二进制或文本文件，无行尾，先用 --dry-run 预演
    SendFile {
        #[command(flatten)]
        port: PortArgs,
        file: PathBuf,
        #[arg(long,default_value="1024",value_parser=clap::value_parser!(u16).range(1..=16384))]
        chunk: u16,
        #[arg(long,default_value="20",value_parser=clap::value_parser!(u32).range(..=600000))]
        delay_ms: u32,
        #[arg(long)]
        dry_run: bool,
    },
}

#[derive(Subcommand)]
pub enum CoreCommand {
    /// 从标准输入 JSON 创建或替换串口连接、命令组。替换和删除需要 --yes
    Config {
        #[arg(value_parser=["profile","group"])]
        kind: String,
        #[arg(value_parser=["create","replace","delete"])]
        action: String,
        name: String,
        #[arg(long)]
        yes: bool,
    },
    /// 生成 Bash、Zsh、Fish、PowerShell 补全脚本
    Completion {
        #[arg(value_enum)]
        shell: clap_complete::Shell,
    },
    /// 调用系统 OpenSSH 进行交互登录，使用系统 known_hosts
    Ssh {
        destination: String,
        #[arg(short,long,default_value="22",value_parser=clap::value_parser!(u16).range(1..))]
        port: u16,
    },
    /// 离线使用指南。agent 为 AI 操作说明，all 输出完整 Markdown
    Guide {
        #[arg(default_value="start",value_parser=crate::discover::GUIDE_TOPICS)]
        topic: String,
    },
    /// 当前程序、系统、配置目录及更新来源
    Doctor,
    /// 离线列出实际支持的命令与会话能力
    Capabilities,
    /// 离线查询命令参数、默认值、冲突及退出码
    Schema { command: String },
    /// 查看已保存串口，不枚举在线设备
    Profile {
        #[arg(value_parser=["ls","show"],default_value="ls")]
        action: String,
        name: Option<String>,
    },
    /// 枚举串口。默认显示所有类型，数字代表本机 COM 编号
    #[command(visible_alias = "list")]
    Ls {
        #[arg(short, long)]
        long: bool,
        #[arg(short = 'a', long)]
        all: bool,
        /// 仅用于离线测试。不会调用设备枚举或打开端口
        #[arg(long, hide = true)]
        fixture: Option<PathBuf>,
    },
    /// 查看解析后的设备与配置，不打开设备
    Info(PortArgs),
    /// 前台连接，简写 cx 1 115200。/exit 退出，/hex 发送单个 HEX 帧
    Open(Open),
    /// 列出当前配置下可复用的桌面串口与 CLI 后台会话
    Ps,
    /// 只读附加，Ctrl+C 仅退出当前查看器
    Attach { id: String },
    /// 查看桌面串口或后台会话最近的接收行
    Logs {
        id: String,
        #[arg(long, default_value = "100")]
        tail: usize,
        #[arg(short = 'f', long)]
        follow: bool,
    },
    /// 关闭本用户启动的 CLI 会话
    Close { id: String },
    /// 只等待订阅之后的新输入，不发送
    Wait {
        #[arg(long)]
        session: String,
        #[arg(
            long,
            conflicts_with = "expect_regex",
            required_unless_present = "expect_regex"
        )]
        expect: Option<String>,
        #[arg(long)]
        expect_regex: Option<String>,
        #[arg(long)]
        fail_on: Vec<String>,
        #[arg(long,value_parser=duration,default_value="2s")]
        timeout: Duration,
    },
    /// 发送至串口或 tcp://、udp://、telnet://主机:端口，--dry-run 仅预览字节
    #[command(
        after_help = "复用桌面或后台串口 cx ps --json 后用 cx send --session ID AT --dry-run --json\n文本 cx send 1 AT --expect OK --timeout 3s\nHEX cx send 1 '01 03' --hex\n标准输入 cx send 1 --raw\n离线 cx send 1 AT --dry-run --json\n文本默认 CRLF，HEX 和原始输入默认无行尾。每帧最多 16 KiB，默认等待 2 秒，无条件时静默 200 ms 结束，回复上限 64 KiB。"
    )]
    Send(Send),
    /// 录制原始 RX，- 表示标准输入，拒绝覆盖已有文件
    Rec {
        /// 已有会话 ID，目标位置填写 start 或 stop
        #[arg(long,conflicts_with_all=["duration","split","max_bytes"])]
        session: Option<String>,
        #[command(flatten)]
        port: PortArgs,
        #[arg(short, long)]
        output: Option<PathBuf>,
        /// 录制时长，裸数字为秒，支持 ms/s/m/h
        #[arg(short='t',long,value_parser=duration)]
        duration: Option<Duration>,
        #[arg(long,value_parser=size)]
        split: Option<u64>,
        #[arg(long,value_parser=size)]
        max_bytes: Option<u64>,
    },
    /// 离线搜索静态文件。每个命中行输出一次
    Search {
        query: String,
        #[arg(short, long)]
        file: PathBuf,
        #[arg(long)]
        index: Option<PathBuf>,
        #[arg(long, default_value = "1")]
        from_line: NonZeroU64,
        #[arg(long, default_value = "100")]
        limit: NonZeroU64,
    },
    /// 建立离线搜索索引
    Index {
        file: PathBuf,
        #[arg(short, long)]
        output: PathBuf,
    },
    /// 离线校验。完整算法列表见 capabilities --json
    Crc { algorithm: String, hex: String },
    /// 查看串口命令组，find 跨协议按组名和预设名称查找，不打印内容
    Cmd {
        #[arg(value_parser=["ls","show","find"],default_value="ls")]
        action: String,
        name: Option<String>,
    },
    /// 按桌面端的命令组顺序执行。每条等待写完或匹配后才继续
    #[command(
        after_help = "默认仅等待写完。指定 --expect 或 --until 时每步单独判断，失败立即停止。"
    )]
    Run {
        #[command(flatten)]
        port: PortArgs,
        group: String,
        #[arg(long, default_value = "1")]
        count: NonZeroU64,
        #[arg(long)]
        dry_run: bool,
        #[command(flatten)]
        request: Request,
    },
    /// 从当前 GitHub 仓库的 Releases 检查或安装独立版
    Update {
        /// 仅检查，不下载
        #[arg(long, conflicts_with = "yes")]
        check: bool,
        /// 无交互确认安装，仍必须通过签名校验
        #[arg(short = 'y', long)]
        yes: bool,
    },
}
#[derive(Args, Default)]
pub struct PortArgs {
    /// COM 编号、设备路径或连接名称。仅 rec 可使用 -
    pub target: String,
    #[arg(short='b',long,value_parser=clap::value_parser!(u32).range(1..))]
    pub baud: Option<u32>,
    #[arg(long)]
    pub encoding: Option<String>,
    #[arg(long,value_parser=["crlf","lf","cr","none"])]
    pub eol: Option<String>,
    #[arg(long,value_parser=clap::value_parser!(u8).range(5..=8))]
    pub data_bits: Option<u8>,
    #[arg(long)]
    pub stop_bits: Option<f64>,
    #[arg(long,value_parser=["none","even","odd","mark","space"])]
    pub parity: Option<String>,
    #[arg(long,value_parser=["none","hardware","software"])]
    pub flow: Option<String>,
    #[arg(long,action=clap::ArgAction::Set)]
    pub dtr: Option<bool>,
    #[arg(long,action=clap::ArgAction::Set)]
    pub rts: Option<bool>,
    /// 写入超时，裸数字为毫秒，0 至 60000 ms
    #[arg(long,value_parser=milliseconds)]
    pub write_timeout: Option<u32>,
    /// 打开超时，裸数字为毫秒，0 至 60000 ms
    #[arg(long,value_parser=milliseconds)]
    pub open_timeout: Option<u32>,
}
#[derive(Args, Default)]
pub struct Open {
    /// 启动本机后台所有者，返回会话 ID
    #[arg(short = 'd', long)]
    pub detach: bool,
    #[command(flatten)]
    pub port: PortArgs,
    #[arg(value_parser=clap::value_parser!(u32).range(1..),conflicts_with="baud")]
    pub speed: Option<u32>,
}
#[derive(Args)]
pub struct Send {
    /// 复用 CLI 后台或桌面串口，按 cx ps 的 ID 定位，不更改串口参数
    #[arg(long,conflicts_with_all=["baud","encoding","data_bits","stop_bits","parity","flow","dtr","rts","write_timeout","open_timeout"])]
    pub session: Option<String>,
    #[command(flatten)]
    pub port: PortArgs,
    #[arg(required_unless_present = "raw", conflicts_with = "raw")]
    pub text: Option<String>,
    #[arg(long, conflicts_with = "raw")]
    pub hex: bool,
    /// 原始二进制从标准输入读取，无行尾
    #[arg(long,conflicts_with_all=["crc","eol"])]
    pub raw: bool,
    #[arg(long)]
    pub crc: Option<String>,
    #[arg(long)]
    pub dry_run: bool,
    #[command(flatten)]
    pub request: Request,
    #[arg(long, default_value = "1")]
    pub count: NonZeroU64,
    /// 重复间隔，裸数字为秒，支持 ms/s/m/h，默认 100ms
    #[arg(long,value_parser=duration)]
    pub every: Option<Duration>,
}
#[derive(Args, Default)]
pub struct Request {
    /// 预演时拒绝无法解析的别名
    #[arg(long, requires = "dry_run")]
    pub strict_target: bool,
    /// MODBUS 的校验字节顺序
    #[arg(long,value_parser=["low-first","high-first"])]
    pub crc_order: Option<String>,
    /// 匹配任意位置的字节子串
    #[arg(long, conflicts_with_all=["expect","expect_regex","no_wait"])]
    pub until: Option<String>,
    /// 区分大小写，匹配完整行
    #[arg(long, conflicts_with_all=["expect_regex","no_wait"])]
    pub expect: Option<String>,
    /// 使用 Rust regex 匹配完整行，整行相等请加 ^ 和 $
    #[arg(long, conflicts_with = "no_wait")]
    pub expect_regex: Option<String>,
    /// 完整失败行，可重复，需配合 --expect 或 --expect-regex
    #[arg(long)]
    pub fail_on: Vec<String>,
    /// 等待上限，裸数字为秒，支持 ms/s/m/h
    #[arg(long,value_parser=duration,default_value="2s")]
    pub timeout: Duration,
    /// 仅确认写入
    #[arg(long)]
    pub no_wait: bool,
}
fn milliseconds(s: &str) -> Result<u32, String> {
    let n = units(
        s,
        &[
            ("ms", 1),
            ("s", 1000),
            ("m", 60000),
            ("h", 3600000),
            ("", 1),
        ],
        true,
    )?;
    if n > 60000 {
        return Err("超时最大为 60000 ms".into());
    }
    Ok(n as u32)
}
fn units(s: &str, units: &[(&str, u64)], zero: bool) -> Result<u64, String> {
    for &(unit, k) in units {
        if let Some(n) = s.strip_suffix(unit) {
            if let Some(value) = n
                .parse::<u64>()
                .ok()
                .and_then(|n| n.checked_mul(k))
                .filter(|&n| zero || n > 0)
            {
                return Ok(value);
            }
        }
    }
    Err(format!("请输入正整数及支持的单位，收到 {s}"))
}
pub(crate) fn duration(s: &str) -> Result<Duration, String> {
    units(
        s,
        &[
            ("ms", 1),
            ("s", 1000),
            ("m", 60000),
            ("h", 3600000),
            ("", 1000),
        ],
        false,
    )
    .map(Duration::from_millis)
}
fn size(s: &str) -> Result<u64, String> {
    units(
        s,
        &[
            ("KiB", 1024),
            ("MiB", 1 << 20),
            ("GiB", 1 << 30),
            ("B", 1),
            ("", 1),
        ],
        false,
    )
}

#[test]
fn top_level_commands_fit_one_mib_stack() {
    use clap::CommandFactory;
    // 在所有平台复现 Windows 调试版的启动栈预算。只解析参数，不读取配置或打开串口。
    std::thread::Builder::new()
        .name("cx-parse".into())
        .stack_size(1024 * 1024)
        .spawn(|| {
            let definition = Cli::command();
            for args in [
                &["ps", "--json"][..],
                &["guide", "agent", "--json"],
                &["script", "1", "steps.json", "--dry-run"],
                &["dashboard", "sample.log", "--template", "rules.json"],
            ] {
                assert!(definition.find_subcommand(args[0]).is_some());
                let parsed = Cli::try_parse_from(["cx"].iter().chain(args)).unwrap();
                assert!(parsed.command.is_some());
            }
            assert!(Cli::try_parse_from(["cx", "dashboard", "sample.log"]).is_err());
        })
        .unwrap()
        .join()
        .unwrap();
}

#[test]
fn duration_units_are_compatible() {
    assert_eq!(milliseconds("3000"), milliseconds("3s"));
    assert_eq!(duration("3"), duration("3000ms"));
    assert_eq!(milliseconds("0ms"), Ok(0));
    assert!(duration("0").is_err());
    assert!(milliseconds("60001").is_err());
    assert!(duration("18446744073709551615h").is_err());
}
