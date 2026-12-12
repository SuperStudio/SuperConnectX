//! 每个会话独立识别密码提示和分次输入。只控制发送日志和历史，绝不改写发往设备的字节。
use regex::{bytes, Regex};
use std::{
    sync::LazyLock,
    time::{Duration, Instant},
};

const TAIL: usize = 192;
const LIMIT: usize = 4096;
const WINDOW: Duration = Duration::from_secs(60);

static PROMPT: LazyLock<bytes::Regex> = LazyLock::new(|| {
    bytes::Regex::new(
        r"(?ix)
        \[sudo\]\s*password\s*for |
        \b(?:password|passphrase|passwd)(?:\s+for[^\r\n:]{1,160})?\s*[:：] |
        \b(?:current|old|new|retype)\s+(?:unix\s+)?password\b |
        \benter\s+(?:your\s+)?(?:password|passphrase)\b |
        (?:密码|口令)\s*[:：]",
    )
    .unwrap()
});
static CREDENTIAL: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"(?ix)
        \b(?:sudo|su)\b[^\r\n]*\s-S\b |
        \b(?:sshpass|passwd|chpasswd|smbpasswd|htpasswd)\b |
        \b(?:mysql|mysqldump|mysqladmin|psql|mongo|mongosh)\w*\b[^\r\n]*\s-p |
        \b(?:curl|wget|svn|git|ftp|sftp|lftp)\b[^\r\n]*\s-{1,2}u(?:ser(?:name)?)?\s |
        \b\w*(?:password|passwd|passphrase|secret|token|api[-_]?key|pwd)\w*\s*(?:[=:]|\s)",
    )
    .unwrap()
});

#[derive(Default)]
pub(crate) struct InputGuard {
    tail: Vec<u8>,
    prompted: Option<Instant>,
    partial: String,
    hidden: bool,
}

impl InputGuard {
    pub fn observe(&mut self, data: &[u8]) {
        if data.is_empty() {
            return;
        }
        // 只复制跨包边界，避免大块连续接收时额外分配整包。
        let n = data.len().min(TAIL);
        self.tail.extend_from_slice(&data[..n]);
        if PROMPT.is_match(&self.tail) || (data.len() > n && PROMPT.is_match(data)) {
            self.prompted = Some(Instant::now());
            self.tail.clear();
        }
        if data.len() > n {
            self.tail.clear();
            self.tail.extend_from_slice(&data[data.len() - TAIL..]);
            // 已识别的提示不能在下一个普通包里重复开窗。
            if PROMPT.is_match(&self.tail) {
                self.tail.clear();
            }
        } else if self.tail.len() > TAIL {
            self.tail.drain(..self.tail.len() - TAIL);
        }
    }

    pub fn mask(&mut self, text: &str) -> bool {
        if self.prompted.is_some_and(|t| t.elapsed() < WINDOW) {
            self.partial.clear();
            self.hidden = false;
            return true;
        }
        self.prompted = None;
        let mut masked = false;
        // 每包可能有多行。任意一行命中时整包隐藏，末行状态留给下一次按键。
        for part in text.split_inclusive(['\r', '\n']) {
            if !self.hidden {
                if self.partial.len() + part.len() <= LIMIT {
                    self.partial.push_str(part);
                    self.hidden = CREDENTIAL.is_match(&self.partial);
                } else {
                    // 超长未完成行不再积攒明文。
                    self.hidden = true;
                }
            }
            masked |= self.hidden;
            if self.hidden {
                self.partial.clear();
            }
            if part.ends_with(['\r', '\n']) {
                self.partial.clear();
                self.hidden = false;
            }
        }
        masked
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn split_prompts_expire_and_do_not_affect_other_sessions() {
        for prompt in [
            "Password: ",
            "[sudo] password for user:",
            "Enter passphrase for key:",
            "输入密码：",
        ] {
            let mut guard = InputGuard::default();
            for byte in prompt.as_bytes() {
                guard.observe(&[*byte]);
            }
            assert!(guard.mask("a"));
            assert!(guard.mask("b\r"));
            assert!(!InputGuard::default().mask("AT\r"));
            guard.prompted = Some(Instant::now() - WINDOW);
            guard.observe(b"ok");
            assert!(!guard.mask("AT\r"));
        }
    }

    #[test]
    fn masks_static_and_fragmented_credentials() {
        for command in [
            "curl -u user:demo",
            "sudo -S",
            "API_TOKEN=demo",
            "mysql -pdemo",
            "sshpass -p demo",
            "tool --password demo",
            "AT\npasswd\r",
        ] {
            assert!(InputGuard::default().mask(command));
        }
        let mut guard = InputGuard::default();
        assert!(!guard.mask("mysql "));
        assert!(guard.mask("-p"));
        assert!(guard.mask("a"));
        assert!(guard.mask("b\r\n"));
        assert!(!guard.mask("mkdir -p /tmp/example\n"));
    }

    #[test]
    fn bounded_state_and_prompts_inside_large_reads() {
        let mut guard = InputGuard::default();
        guard.observe(&[&[0xff; 512][..], b"Password:", &[0; 512]].concat());
        assert!(guard.mask("demo"));
        assert!(guard.tail.len() <= TAIL);
        let mut other = InputGuard::default();
        assert!(other.mask(&"a".repeat(LIMIT + 1)));
        assert!(other.partial.is_empty());
        assert!(other.mask("\r"));
        assert!(!other.mask("AT\n"));
    }
}
