//! 本机 CLI 会话。套接字限制在当前用户私有目录，连接断开即释放写租约。
//! 只有所有者线程接触驱动。慢客户端只读取有界快照，不能阻塞串口采集。
mod buffer;
mod control;
mod ipc;
mod launch;
mod remote;
mod runtime;
mod server;

pub use control::{control, list, logs};
pub use launch::launch;
pub use remote::{connect, wait};
// 保留原有 background::Remote 路径，供持有连接的调用方引用。
#[allow(unused_imports)]
pub use remote::Remote;
