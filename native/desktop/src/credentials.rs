//! 连接密码只在原生握手期间读取。按目标、账号、认证方式和 SSH 指纹隔离，导入配置不能请求凭据。
use keyring::Entry;
use serde::{Deserialize, Serialize};
type Result<T> = std::result::Result<T, String>;

#[derive(Deserialize, Serialize, Default, Clone, Copy, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Policy {
    #[default]
    Once,
    Save,
    Use,
    Forget,
}

fn account(kind: &str, host: &str, port: u16, user: &str, pin: &str) -> String {
    serde_json::json!([kind, host, port, user, pin]).to_string()
}
fn resolve<T>(
    entry: &Entry,
    policy: Policy,
    provided: String,
    login: impl FnOnce(String) -> Result<T>,
) -> Result<T> {
    // 保存必须在成功认证之后，避免输错口令时覆盖可用的旧凭据。
    match policy {
        Policy::Once => login(provided),
        Policy::Save => {
            if provided.is_empty() {
                return Err("请输入要保存的密码或口令".into());
            }
            let connected = login(provided.clone())?;
            entry
                .set_password(&provided)
                .map_err(|_| "系统凭据库写入失败，已断开，请选择仅本次")?;
            Ok(connected)
        }
        Policy::Use => login(
            entry
                .get_password()
                .map_err(|_| "无已保存的密码或系统凭据库不可用")?,
        ),
        Policy::Forget => {
            match entry.delete_credential() {
                Ok(()) | Err(keyring::Error::NoEntry) => {}
                Err(_) => return Err("无法删除系统凭据".into()),
            }
            Err("已清除此目标的系统凭据，请重新连接".into())
        }
    }
}
pub fn authenticate<T>(
    target: (&str, &str, u16, &str, &str),
    policy: Policy,
    provided: String,
    login: impl FnOnce(String) -> Result<T>,
) -> Result<T> {
    if policy == Policy::Once {
        return login(provided);
    }
    if crate::is_smoke() || crate::measure_idle() {
        return Err("测试不访问系统凭据".into());
    }
    let (kind, host, port, user, pin) = target;
    if kind.starts_with("ssh") && !pin.starts_with("SHA256:") {
        return Err("请先核实 SSH 指纹".into());
    }
    let key = account(kind, host, port, user, pin);
    let entry = Entry::new("superconnectx.superstudio.connections", &key)
        .map_err(|_| "系统凭据库不可用")?;
    resolve(&entry, policy, provided, login)
}
#[test]
fn scoped_login() {
    let entry = Entry::new_with_credential(Box::new(keyring::mock::MockCredential::default()));
    let a = account("ssh", "host", 22, "u", "pin");
    for other in [
        account("ssh", "host", 22, "u", "new"),
        account("key", "host", 22, "u", "pin"),
        account("ssh", "host", 22, "v", "pin"),
    ] {
        assert_ne!(a, other)
    }
    resolve(&entry, Policy::Save, "good".into(), Ok).unwrap();
    assert!(resolve::<()>(&entry, Policy::Save, "bad".into(), |_| Err("denied".into())).is_err());
    assert_eq!(
        resolve(&entry, Policy::Use, String::new(), Ok).unwrap(),
        "good"
    );
    assert!(resolve::<()>(&entry, Policy::Forget, String::new(), |_| panic!()).is_err());
    assert!(resolve::<()>(&entry, Policy::Use, String::new(), |_| panic!()).is_err());
}
