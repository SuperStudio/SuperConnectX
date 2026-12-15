//! 权限在存储层执行，命令别名和被动、主动数据连接共用同一检查。
use std::{
    fmt::Debug,
    path::{Path, PathBuf},
};
use tokio::io::AsyncRead;
use unftp_core::{
    auth::UserDetail,
    storage::{ErrorKind, Fileinfo, Result, StorageBackend},
};
use unftp_sbe_fs::Filesystem;

pub fn defaults() -> Vec<String> {
    ["get", "put", "delete", "rename"]
        .map(String::from)
        .to_vec()
}
pub fn valid(ops: &[String]) -> bool {
    ops.len() <= 4
        && ops
            .iter()
            .all(|op| matches!(op.as_str(), "get" | "put" | "delete" | "rename"))
}
#[derive(Debug)]
pub struct Restricted(pub Filesystem, pub Vec<String>);
impl Restricted {
    fn require(&self, op: &str) -> Result<()> {
        if self.1.iter().any(|s| s == op) {
            Ok(())
        } else {
            Err(ErrorKind::PermissionDenied.into())
        }
    }
}

#[async_trait::async_trait]
impl<U: UserDetail> StorageBackend<U> for Restricted {
    type Metadata = <Filesystem as StorageBackend<U>>::Metadata;
    fn enter(&mut self, user: &U) -> std::io::Result<()> {
        self.0.enter(user)
    }
    fn supported_features(&self) -> u32 {
        // MD5 也会读取文件，只有允许下载时才通告。
        let features = <Filesystem as StorageBackend<U>>::supported_features(&self.0);
        if self.require("get").is_ok() {
            features
        } else {
            features & !unftp_core::storage::FEATURE_SITEMD5
        }
    }
    async fn metadata<P: AsRef<Path> + Send + Debug>(&self, u: &U, p: P) -> Result<Self::Metadata> {
        self.0.metadata(u, p).await
    }
    async fn list<P: AsRef<Path> + Send + Debug>(
        &self,
        u: &U,
        p: P,
    ) -> Result<Vec<Fileinfo<PathBuf, Self::Metadata>>> {
        self.0.list(u, p).await
    }
    async fn get<P: AsRef<Path> + Send + Debug>(
        &self,
        u: &U,
        p: P,
        pos: u64,
    ) -> Result<Box<dyn AsyncRead + Send + Sync + Unpin>> {
        self.require("get")?;
        self.0.get(u, p, pos).await
    }
    async fn put<P: AsRef<Path> + Send + Debug, R: AsyncRead + Send + Sync + Unpin + 'static>(
        &self,
        u: &U,
        input: R,
        p: P,
        pos: u64,
    ) -> Result<u64> {
        self.require("put")?;
        self.0.put(u, input, p, pos).await
    }
    async fn cwd<P: AsRef<Path> + Send + Debug>(&self, u: &U, p: P) -> Result<()> {
        self.0.cwd(u, p).await
    }
    async fn mkd<P: AsRef<Path> + Send + Debug>(&self, u: &U, p: P) -> Result<()> {
        self.require("put")?;
        self.0.mkd(u, p).await
    }
    async fn del<P: AsRef<Path> + Send + Debug>(&self, u: &U, p: P) -> Result<()> {
        self.require("delete")?;
        self.0.del(u, p).await
    }
    async fn rmd<P: AsRef<Path> + Send + Debug>(&self, u: &U, p: P) -> Result<()> {
        self.require("delete")?;
        self.0.rmd(u, p).await
    }
    async fn rename<P: AsRef<Path> + Send + Debug>(&self, u: &U, p: P, to: P) -> Result<()> {
        self.require("rename")?;
        self.0.rename(u, p, to).await
    }
}
#[test]
fn restricted_storage() {
    let dir = tempfile::tempdir().unwrap();
    let store = Restricted(Filesystem::new(dir.path()).unwrap(), vec!["get".into()]);
    let user = unftp_core::auth::DefaultUser;
    std::fs::write(dir.path().join("a"), "demo").unwrap();
    tokio::runtime::Builder::new_current_thread()
        .build()
        .unwrap()
        .block_on(async {
            assert!(store.get(&user, "a", 0).await.is_ok());
            assert!(store.mkd(&user, "b").await.is_err());
            assert!(store.put(&user, tokio::io::empty(), "a", 0).await.is_err());
            assert!(store.rename(&user, "a", "c").await.is_err());
            assert!(store.del(&user, "a").await.is_err());
        });
    assert_eq!(
        std::fs::read_to_string(dir.path().join("a")).unwrap(),
        "demo"
    );
}
