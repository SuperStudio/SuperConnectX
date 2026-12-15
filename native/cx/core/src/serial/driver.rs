//! 复用同一个系统句柄。驱动无法表达的组合直接拒绝，不能默默改成其他校验位。
use super::{Params, Update};
use crate::{err, WAIT};
use serialport::SerialPort;
use std::{
    io::{self, Read, Write},
    time::{Duration, Instant},
};
#[cfg(unix)]
type Handle = serialport::TTYPort;
#[cfg(windows)]
type Handle = serialport::COMPort;

pub struct Device {
    inner: Handle,
    // 持有到驱动关闭。不要删除锁文件，删除后别的进程可能锁住同路径的新文件。
    _reservation: std::fs::File,
    write_ms: u32,
    deadline: Option<Instant>,
}

fn compatible(data: u8, stop: f64, parity: &str, windows: bool, linux: bool) -> Result<(), String> {
    if parity == "mark" || parity == "space" {
        if !windows && !linux {
            return Err(
                "当前系统串口接口不支持 Mark / Space 校验，可保存配置供 Windows 或 Linux 使用"
                    .into(),
            );
        }
    } else {
        super::parity(parity)?;
    }
    if stop == 1.5 && (!windows || data != 5) {
        return Err("1.5 停止位需要 Windows 和 5 数据位".into());
    }
    if windows && stop == 2. && data == 5 {
        return Err("Windows 的 5 数据位只能搭配 1 或 1.5 停止位".into());
    }
    Ok(())
}

pub const LINUX_ACCESS_DENIED: &str =
    "串口读写权限不足，请安装 Linux 桌面 deb 或检查设备所属组并重新登录";

fn open_error(error: serialport::Error) -> String {
    // 只识别驱动打开设备时的 EACCES，配置目录或锁文件不可写不能用串口规则修复。
    if cfg!(target_os = "linux")
        && error.kind() == serialport::ErrorKind::Io(io::ErrorKind::PermissionDenied)
    {
        return LINUX_ACCESS_DENIED.into();
    }
    err(error)
}

#[test]
fn serial_open_permission_error() {
    let denied = serialport::ErrorKind::Io(io::ErrorKind::PermissionDenied);
    assert_eq!(
        open_error(serialport::Error::new(denied, "denied")),
        if cfg!(target_os = "linux") {
            LINUX_ACCESS_DENIED
        } else {
            "denied"
        }
    );
    assert_eq!(
        open_error(serialport::Error::new(
            serialport::ErrorKind::NoDevice,
            "busy"
        )),
        "busy"
    );
}

impl Params {
    pub fn open(
        self,
        expected: &crate::ports::Port,
        baud: u32,
        config: &std::path::Path,
        enumerate: impl FnOnce() -> Result<Vec<crate::ports::Port>, String>,
    ) -> Result<Device, String> {
        let name = &expected.path;
        if baud == 0 {
            return Err("无效波特率".into());
        }
        let reservation = crate::ports::reserve(config, name)?;
        let found = enumerate()?;
        if !found.iter().any(|p| {
            p.path == *name
                && p.serial_number == expected.serial_number
                && p.vendor_id == expected.vendor_id
                && p.product_id == expected.product_id
        }) {
            return Err("串口已离线或身份发生变化，请重新选择".into());
        }
        // macOS 的 PTY 无 IOSSIOSPEED，仅数字伪终端跳过硬件速率设置。
        #[cfg(target_os = "macos")]
        let baud = if crate::ports::pty(name) { 0 } else { baud };
        compatible(
            self.data_bits,
            self.stop_bits,
            &self.parity,
            cfg!(windows),
            cfg!(target_os = "linux"),
        )?;
        let builder = self.configure(serialport::new(name, baud))?.timeout(WAIT);
        // 有些驱动会阻塞在 open。等待超时后丢弃迟到的句柄，不能再给它写控制线或数据。
        let mut inner = if self.read_timeout == 0 {
            builder.open_native().map_err(open_error)?
        } else {
            let (tx, rx) = std::sync::mpsc::sync_channel(1);
            std::thread::Builder::new()
                .name("serial-open".into())
                .spawn(move || {
                    let _ = tx.send(builder.open_native());
                })
                .map_err(err)?;
            rx.recv_timeout(Duration::from_millis(self.read_timeout.into()))
                .map_err(|_| "打开串口超时")?
                .map_err(open_error)?
        };
        #[cfg(any(windows, target_os = "linux"))]
        platform::init(&mut inner, &self)?;
        // 缺省沿用驱动状态，只有明确保存的设置才下发控制电平。
        if let Some(level) = self.dtr {
            inner.write_data_terminal_ready(level).map_err(err)?;
        }
        if self.flow_control != "hardware" {
            if let Some(level) = self.rts {
                inner.write_request_to_send(level).map_err(err)?;
            }
        }
        Ok(Device {
            inner,
            _reservation: reservation,
            write_ms: self.write_timeout,
            deadline: None,
        })
    }
}
impl Read for Device {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        self.receive(buf)
    }
}
impl Device {
    pub fn available(&self) -> io::Result<u32> {
        self.inner.bytes_to_read().map_err(Into::into)
    }
    pub fn receive(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        self.inner.read(buf)
    }
    pub fn send(&mut self, bytes: &[u8]) -> io::Result<usize> {
        let part = &bytes[..bytes.len().min(512)];
        if self.write_ms == 0 {
            return self.inner.write(part);
        }
        // 写超时覆盖整条消息，包括分片之间的等待。读轮询保持短超时以便及时响应断开。
        let limit = *self
            .deadline
            .get_or_insert_with(|| Instant::now() + Duration::from_millis(self.write_ms.into()));
        let remain = limit
            .checked_duration_since(Instant::now())
            .ok_or_else(|| io::Error::new(io::ErrorKind::TimedOut, "串口写入超时"))?;
        self.inner
            .set_timeout(remain.max(Duration::from_millis(1)))?;
        let written = self.inner.write(part);
        self.inner.set_timeout(WAIT)?;
        let n = written?;
        if n == bytes.len() {
            self.deadline = None
        }
        Ok(n)
    }
    pub fn apply(&mut self, change: Update) -> Result<(), String> {
        match change {
            Update::WriteTimeout(ms) if ms <= 60000 => {
                self.write_ms = ms;
                Ok(())
            }
            Update::WriteTimeout(_) => Err("写超时不能超过 60000 毫秒".into()),
            Update::Dtr(v) => self.inner.write_data_terminal_ready(v).map_err(err),
            Update::Rts(v) => {
                if self.inner.flow_control().map_err(err)? == serialport::FlowControl::Hardware {
                    return Err("硬件流控已接管 RTS".into());
                }
                self.inner.write_request_to_send(v).map_err(err)
            }
            #[cfg(windows)]
            Update::Parity(_) | Update::StopBits(_) | Update::DataBits(_) => {
                platform::set(&mut self.inner, &change)
            }
            #[cfg(target_os = "linux")]
            Update::Parity(v) => platform::set(&mut self.inner, &v),
            other => other.apply_driver(&mut self.inner),
        }
    }
}

#[cfg(target_os = "linux")]
mod platform {
    use super::*;
    use std::os::fd::AsRawFd;
    pub fn init(port: &mut Handle, params: &Params) -> Result<(), String> {
        // 旧进程留下的 CMSPAR 也必须清除，否则普通奇偶校验会沿用固定校验。
        set(port, &params.parity)
    }
    pub fn set(port: &mut Handle, mode: &str) -> Result<(), String> {
        use libc::{CMSPAR, PARENB, PARODD};
        let bits = match mode {
            "none" => 0,
            "even" => PARENB,
            "odd" => PARENB | PARODD,
            "mark" => PARENB | CMSPAR | PARODD,
            "space" => PARENB | CMSPAR,
            _ => return Err("未知校验位".into()),
        };
        let fd = port.as_raw_fd();
        // 使用 termios2 保留 BOTHER 自定义速率，读回异常时恢复原结构。
        let get = || -> Result<libc::termios2, String> {
            let mut attrs = std::mem::MaybeUninit::<libc::termios2>::uninit();
            if unsafe { libc::ioctl(fd, libc::TCGETS2, attrs.as_mut_ptr()) } < 0 {
                return Err(err(io::Error::last_os_error()));
            }
            Ok(unsafe { attrs.assume_init() })
        };
        let put = |value: &libc::termios2| (unsafe { libc::ioctl(fd, libc::TCSETS2, value) }) == 0;
        let old = get()?;
        let mask = CMSPAR | PARENB | PARODD;
        if old.c_cflag & mask == bits {
            return Ok(());
        }
        let mut next = old;
        next.c_cflag = (next.c_cflag & !mask) | bits;
        if !put(&next) {
            return Err(err(io::Error::last_os_error()));
        }
        if !get().is_ok_and(|p| p.c_cflag & mask == bits) {
            if !put(&old) || !get().is_ok_and(|p| p.c_cflag & mask == old.c_cflag & mask) {
                return Err("校验位恢复失败，请检查设备后重连".into());
            }
            return Err("当前串口驱动不支持所选校验位".into());
        }
        Ok(())
    }
}

#[cfg(windows)]
mod platform {
    use super::*;
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Devices::Communication::*;
    pub fn init(port: &mut Handle, p: &Params) -> Result<(), String> {
        if p.stop_bits == 1.5 {
            set(port, &Update::StopBits(1.5))?
        }
        if matches!(p.parity.as_str(), "mark" | "space") {
            set(port, &Update::Parity(p.parity.clone()))?
        }
        Ok(())
    }
    pub fn set(port: &mut Handle, change: &Update) -> Result<(), String> {
        let file = port.as_raw_handle();
        let get = || -> Result<DCB, String> {
            let mut d = DCB {
                DCBlength: std::mem::size_of::<DCB>() as u32,
                ..Default::default()
            };
            // DCB 从当前句柄读取，只更改选中的字段。系统 API 在调用返回前完成拷贝。
            if unsafe { GetCommState(file, &mut d) } == 0 {
                return Err(err(io::Error::last_os_error()));
            }
            Ok(d)
        };
        let old = get()?;
        let mut d = old;
        match change {
            Update::Parity(v) => {
                d.Parity = match v.as_str() {
                    "none" => NOPARITY,
                    "odd" => ODDPARITY,
                    "even" => EVENPARITY,
                    "mark" => MARKPARITY,
                    "space" => SPACEPARITY,
                    _ => return Err("未知校验位".into()),
                };
                d._bitfield = (d._bitfield & !2) | if d.Parity == NOPARITY { 0 } else { 2 };
            }
            Update::DataBits(n) if (5..=8).contains(n) => d.ByteSize = *n,
            Update::StopBits(n) => {
                d.StopBits = match *n {
                    1. => ONESTOPBIT,
                    1.5 => ONE5STOPBITS,
                    2. => TWOSTOPBITS,
                    _ => return Err("未知停止位".into()),
                }
            }
            _ => return Err("无效的串口参数".into()),
        }
        compatible(
            d.ByteSize,
            match d.StopBits {
                ONE5STOPBITS => 1.5,
                TWOSTOPBITS => 2.,
                _ => 1.,
            },
            "none",
            true,
            false,
        )?;
        let fields = |v: &DCB| (v.ByteSize, v.Parity, v.StopBits, v._bitfield & 2);
        if unsafe { SetCommState(file, &d) } == 0 {
            return Err(err(io::Error::last_os_error()));
        }
        if !get().is_ok_and(|v| fields(&v) == fields(&d)) {
            if unsafe { SetCommState(file, &old) } == 0
                || !get().is_ok_and(|v| fields(&v) == fields(&old))
            {
                return Err("驱动参数恢复失败，请检查设备后重连".into());
            }
            return Err("驱动拒绝串口参数".into());
        }
        Ok(())
    }
}
#[test]
fn supported_framing() {
    assert!(compatible(5, 1.5, "mark", true, false).is_ok());
    assert!(compatible(8, 1.5, "even", true, false).is_err());
    assert!(compatible(5, 2., "none", true, false).is_err());
    assert!(compatible(8, 1., "space", false, true).is_ok());
    assert!(compatible(5, 1.5, "none", false, true).is_err());
    assert!(compatible(8, 1., "mark", false, false).is_err());
}
