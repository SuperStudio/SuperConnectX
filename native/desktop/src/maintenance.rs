//! 只操作由应用登记的分卷和固定文件名的快照。清理不跟随链接，不扫描用户的其他日志。
//!
//! 拆分后的内部职责：
//! - config：四份配置白名单与有界读取，解析日志目录（logs）；
//! - catalog：journal-files.json 目录登记，CATALOG 锁统一保护所有读写；
//! - cleanup：保留活动日志、未登记/越界/链接/非 SCX 文件，按天数与数量清理；
//! - backup：备份列表、下次周期、快照写入与 UI 备份白名单校验；
//! - restore：恢复前暂存校验、恢复前快照与失败项回滚；
//! - command：Tauri 命令入口，负责文件选择、TASK/配置锁顺序与动作分发。
//!
//! 锁顺序：TASK 先于配置写锁（settings → profiles → commands → library →
//! serial-preferences）；读取活动会话保护集合不得持有 CATALOG，清理取得保护集后
//! 再持 CATALOG 完成筛选与登记表写回。上述公开路径与错误文案由本根导出保持兼容。

mod backup;
mod catalog;
mod cleanup;
mod command;
mod config;
mod restore;

#[cfg(test)]
mod tests;

type Result<T> = std::result::Result<T, String>;

pub use catalog::register;
// #[tauri::command] 会在定义模块生成包装宏；main.rs 的 generate_handler! 仍以
// maintenance::maintenance 的路径解析 `__cmd__*` / `__tauri_command_name_*`，因此需一并重导出。
pub use command::maintenance;
#[allow(unused_imports)]
pub use command::{__cmd__maintenance, __tauri_command_name_maintenance};
pub use config::logs;
