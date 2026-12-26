use super::files::publish_export;
use super::screen::{append_recent, Display, Screen};
use super::state::Sessions;
use super::transport::{confirm, run, Ack, Packet, Work};
use super::*;
use crate::journal::{Journal, SharedFiles};
use crate::serial::Update;
use crate::transport::Transport;
use std::io::{self, Write};
use std::sync::mpsc;

#[test]
fn session_defaults_match_new_terminal_tier_and_allow_overrides() {
    assert_eq!(scrollback_preferences(None, None), (DEFAULT_HISTORY, 30));
    for tier in [-1, 0, 1000, 3000, 10000] {
        assert_eq!(scrollback_preferences(Some(tier), Some(50)), (tier, 50));
    }
}

#[test]
fn existing_log_is_untouched() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("原始.log");
    new_log(&path).unwrap().write_all(b"original").unwrap();
    assert_eq!(
        new_log(&path).unwrap_err().kind(),
        io::ErrorKind::AlreadyExists
    );
    assert_eq!(std::fs::read(&path).unwrap(), b"original");
}

fn packet(data: Vec<u8>) -> Work {
    Work::Send(Packet {
        direct: false,
        data,
        text: None,
        done: Ack::Desktop(tokio::sync::oneshot::channel().0),
    })
}

#[test]
fn screen_frame_keeps_its_search_coordinates_after_a_resize() {
    let mut screen = Screen::default();
    screen.grid.resize(77, 17);
    screen.receive("第一行\r\n串口🚀15".as_bytes()).unwrap();
    screen.grid.find("串口🚀15", true, 0).unwrap();
    let old = screen.frame(0, None).unwrap();
    screen.grid.resize(82, 17);
    screen.grid.find("串口🚀15", true, 0).unwrap();
    screen.revision += 1;
    let new = screen.frame(old.revision, None).unwrap();
    assert_eq!(old.size, Some((77, 17)));
    assert_eq!(new.size, Some((82, 17)));
    assert_eq!(old.highlight, Some([77, 84]));
    assert_eq!(new.highlight, Some([82, 89]));
}

#[test]
fn loopback_drains_binary_queue_and_skips_unchanged_frames() {
    let (sender, receiver) = mpsc::sync_channel(16);
    let screen = Display::default();
    let mut output = Vec::new();
    let bytes: Vec<_> = (0..=255u8).cycle().take(16384).collect();
    for _ in 0..16 {
        sender.try_send(packet(bytes.clone())).unwrap()
    }
    assert!(matches!(
        sender.try_send(packet(vec![1])),
        Err(mpsc::TrySendError::Full(_))
    ));
    drop(sender);
    run(None, receiver, &screen, &mut output).unwrap();
    assert_eq!(output, bytes.repeat(16));
    let s = screen.state.lock().unwrap();
    let f = s.frame(0, None).unwrap();
    assert_eq!(f.rx, 262144);
    assert_eq!(f.tx, f.rx);
    assert!(s.frame(f.revision, None).is_none());
}

#[test]
fn redaction_applies_to_ack_journal_and_export_but_not_hex() {
    // 仅模拟成功的驱动回执。设备回显属于 RX，不能用回环来断言 TX 脱敏。
    let dir = tempfile::tempdir().unwrap();
    let files = SharedFiles::default();
    let options = serde_json::from_value(serde_json::json!({
        "enabled": true, "splitMb": 1, "flushMs": 10, "packetMs": 0,
        "timestamp": false, "txPrefix": "TX", "rxPrefix": "RX"
    }))
    .unwrap();
    let screen = Display::default();
    screen.state.lock().unwrap().journal =
        Some(Journal::new(options, files.clone(), dir.path(), "test").unwrap());
    let sent = |text: Option<&str>, data: &[u8]| {
        let (done, ack) = tokio::sync::oneshot::channel();
        confirm(
            Packet {
                direct: false,
                data: data.to_vec(),
                text: text.map(str::to_owned),
                done: Ack::Desktop(done),
            },
            &screen,
        )
        .unwrap();
        ack.blocking_recv().unwrap()
    };
    assert!(!sent(Some("AT\r"), b"AT\r"));
    {
        let mut s = screen.state.lock().unwrap();
        s.receive(b"Pass").unwrap();
        s.receive(b"word:").unwrap();
    }
    assert!(sent(Some("test-input\r"), b"test-input\r"));
    assert!(!sent(None, &[0x1a, 0xff]));
    let mut state = screen.state.lock().unwrap();
    let frame = state.frame(0, Some(0)).unwrap();
    assert!(frame.lines.is_some());
    assert!(serde_json::to_value(frame).unwrap().get("size").is_none());
    let j = state.journal.as_mut().unwrap();
    j.finish().unwrap();
    let path = files.lock().unwrap().parts[0].clone();
    for content in [
        j.tail(32, 4096).0.join("\n"),
        std::fs::read_to_string(path).unwrap(),
    ] {
        assert!(content.contains("AT") && content.contains("***") && content.contains("1A FF"));
        assert!(!content.contains("test-input"));
    }
}

#[test]
fn failed_transport_drops_pending_ack_and_queue() {
    // 本地关闭写半边可确定性地触发失败，不依赖远端复位的时间窗口。
    use std::net::{Shutdown, TcpListener, TcpStream};
    let server = TcpListener::bind(("127.0.0.1", 0)).unwrap();
    let client = TcpStream::connect(server.local_addr().unwrap()).unwrap();
    let _peer = server.accept().unwrap();
    client.shutdown(Shutdown::Write).unwrap();
    let (tx, rx) = mpsc::sync_channel(2);
    let (done, ack) = tokio::sync::oneshot::channel();
    tx.send(Work::Send(Packet {
        direct: false,
        data: vec![1],
        text: Some("early".into()),
        done: Ack::Desktop(done),
    }))
    .unwrap();
    let screen = Display::default();
    assert!(run(Some(Transport::Tcp(client)), rx, &screen, &mut io::sink()).is_err());
    assert!(ack.blocking_recv().is_err());
    assert!(tx.try_send(packet(vec![2])).is_err());
    assert_eq!(screen.state.lock().unwrap().tx, 0);
}

#[test]
fn rejected_update_does_not_stop_worker_or_write_bytes() {
    let (tx, rx) = mpsc::sync_channel(3);
    let (done, ack) = tokio::sync::oneshot::channel();
    tx.send(packet(vec![b'a'])).unwrap();
    tx.send(Work::Configure(Update::Baud(0), done)).unwrap();
    tx.send(packet(vec![b'b'])).unwrap();
    drop(tx);
    let mut out = Vec::new();
    run(None, rx, &Display::default(), &mut out).unwrap();
    assert!(ack.blocking_recv().unwrap().is_err());
    assert_eq!(out, b"ab");
}

#[test]
fn log_error_stops_capture() {
    let (sender, receiver) = mpsc::sync_channel(1);
    sender.send(packet(vec![1, 2])).unwrap();
    drop(sender);
    let screen = Display::default();
    let mut full = &mut [0u8; 1][..];
    let e = run(None, receiver, &screen, &mut full).unwrap_err();
    assert_eq!(e.kind(), io::ErrorKind::WriteZero);
    assert_eq!(screen.state.lock().unwrap().rx, 0);
}

#[test]
fn recent_bytes_keep_tail() {
    let mut window = std::collections::VecDeque::new();
    append_recent(&mut window, &[42; 70000]);
    append_recent(&mut window, &[0, 255]);
    assert_eq!(window.len(), 65536);
    assert_eq!(&window.make_contiguous()[65533..], &[42, 0, 255]);
}

#[test]
fn snapshot_never_replaces_another_live_recording() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("raw.log");
    let mut raw = new_log(&path).unwrap();
    raw.write_all(b"before").unwrap();
    let state = Sessions::default();
    let files = SharedFiles::default();
    files.lock().unwrap().raw = Some(path.clone());
    state.lock().unwrap().files.insert(7, files);
    let tmp = tempfile::NamedTempFile::new_in(dir.path()).unwrap();
    assert!(publish_export(&state, tmp, &path).is_err());
    raw.write_all(b"after").unwrap();
    assert_eq!(std::fs::read(path).unwrap(), b"beforeafter");
}
