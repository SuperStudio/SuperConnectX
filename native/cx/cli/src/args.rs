use clap::{Args, Parser, Subcommand};
use std::{num::NonZeroU64, path::PathBuf, time::Duration};

#[derive(Parser)]
#[command(
    name = "cx",
    disable_version_flag = true,
    about = "SuperConnectX 独立串口与日志工具",
    after_help = "示例  cx 1 115200  |  cx send 1 AT --until OK  |  cx rec - -o demo.log  |  cx update --check"
)]
pub struct Cli {
    /// 版本、目标架构、构建时间及提交
    #[arg(short = 'v', long, visible_short_alias = 'V')]
    pub version: bool,
    /// 机器可读输出。连续结果每行一个 JSON
    #[arg(long, global = true)]
    pub json: bool,
    /// 使用独立配置，不读取桌面端的默认目录
    #[arg(long, global = true, value_name = "DIR")]
    pub config_dir: Option<PathBuf>,
    #[command(subcommand)]
    pub command: Option<Action>,
}
#[derive(Subcommand)]
pub enum Action {
    /// 显示版本、架构、编译时间、提交及编译器
    Version,
    /// 当前程序、系统、配置目录及更新来源
    Doctor,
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
    /// 发送并等待回复，--dry-run 仅预览字节
    Send(Send),
    /// 录制原始 RX，- 表示标准输入，拒绝覆盖已有文件
    Rec {
        #[command(flatten)]
        port: PortArgs,
        #[arg(short, long)]
        output: Option<PathBuf>,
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
    /// 离线校验。支持 modbus、bcc、lrc、sum8
    Crc { algorithm: String, hex: String },
    /// 列出串口命令组和预设名称，不打印内容
    Cmd {
        #[arg(value_parser=["ls"],default_value="ls")]
        action: String,
    },
    /// 按桌面端的命令组顺序执行。每条等待写完或匹配后才继续
    Run {
        #[command(flatten)]
        port: PortArgs,
        group: String,
        #[arg(long, default_value = "1")]
        count: NonZeroU64,
        #[arg(long)]
        dry_run: bool,
        #[arg(long)]
        until: Option<String>,
        #[arg(long,value_parser=duration,default_value="2s")]
        timeout: Duration,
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
    /// COM 编号、路径、连接名称或标准输入 -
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
    #[arg(long)]
    pub write_timeout: Option<u32>,
    #[arg(long)]
    pub open_timeout: Option<u32>,
}
#[derive(Args, Default)]
pub struct Open {
    #[command(flatten)]
    pub port: PortArgs,
    #[arg(value_parser=clap::value_parser!(u32).range(1..),conflicts_with="baud")]
    pub speed: Option<u32>,
}
#[derive(Args)]
pub struct Send {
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
    #[arg(long, conflicts_with = "no_wait")]
    pub until: Option<String>,
    #[arg(long,value_parser=duration,default_value="2s")]
    pub timeout: Duration,
    #[arg(long)]
    pub no_wait: bool,
    #[arg(long, default_value = "1")]
    pub count: NonZeroU64,
    #[arg(long,value_parser=duration)]
    pub every: Option<Duration>,
}
fn units(s: &str, units: &[(&str, u64)]) -> Result<u64, String> {
    for &(unit, k) in units {
        if let Some(n) = s.strip_suffix(unit) {
            if let Some(value) = n
                .parse::<u64>()
                .ok()
                .and_then(|n| n.checked_mul(k))
                .filter(|&n| n > 0)
            {
                return Ok(value);
            }
        }
    }
    Err(format!("请输入正整数及支持的单位，收到 {s}"))
}
fn duration(s: &str) -> Result<Duration, String> {
    units(
        s,
        &[
            ("ms", 1),
            ("s", 1000),
            ("m", 60000),
            ("h", 3600000),
            ("", 1000),
        ],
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
    )
}
