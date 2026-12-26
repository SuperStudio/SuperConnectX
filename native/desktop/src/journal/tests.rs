use super::naming::file_label;
use super::*;
use std::time::{Duration, Instant};

fn options() -> Options {
    Options {
        interactive: false,
        enabled: true,
        max_display_text: 4,
        log_file_name: default_template(),
        remark: String::new(),
        split_mb: 20,
        flush_ms: 100,
        packet_ms: 50,
        timestamp: false,
        tx_prefix: "TX".into(),
        rx_prefix: "RX".into(),
    }
}
#[test]
fn interactive_log_and_timed_export() {
    let dir = tempfile::tempdir().unwrap();
    let files = SharedFiles::default();
    let mut j = Journal::new(options(), files.clone(), dir.path(), "test").unwrap();
    j.interactive(true).unwrap();
    for b in "10%\r20%\r\n\x1b[31m中X\x08文\x1b[0m\x1b]0;title\x07\n".as_bytes() {
        j.receive(&[*b]).unwrap();
    }
    assert!(!files.lock().unwrap().take_rotation());
    j.rotate().unwrap();
    assert!(files.lock().unwrap().take_rotation());
    assert!(!files.lock().unwrap().take_rotation());
    j.receive(b"tail\n").unwrap();
    j.finish().unwrap();
    let mut f = files.lock().unwrap();
    let mut parts = vec![];
    for path in &f.parts {
        parts.push((path.clone(), path.metadata().unwrap().len()));
    }
    let mut out = vec![];
    export(&parts, &mut out, 0).unwrap();
    assert_eq!(
        String::from_utf8(out).unwrap(),
        "RX 20%\nRX 中文\nRX tail\n"
    );
    f.cuts.clear();
    f.mark(0, 0);
    f.mark(3601, parts[0].1);
    let mut tail = vec![];
    export(&parts, &mut tail, f.skip(1, 3602)).unwrap();
    assert_eq!(tail, b"RX tail\n");
}
#[test]
fn upstream_350_template_remark_and_padding() {
    use chrono::{Local, TimeZone};
    let now = Local
        .with_ymd_and_hms(2026, 1, 7, 9, 4, 5)
        .earliest()
        .unwrap()
        + chrono::Duration::milliseconds(8);
    assert_eq!(
        file_label("[%C-%R] %Y-%MM-%DD %hh-%mm-%ss.%fff", "COM5", "小核", now),
        "[COM5-小核] 2026-01-07 09-04-05.008"
    );
    assert_eq!(
        file_label("%C-%R-%M-%D-%h-%m-%s-%f", "COM7", "KERNEL", now),
        "COM7-KERNEL-1-7-9-4-5-8"
    );
    assert_eq!(file_label("%R", "COM5", "%C/../a\\b", now), "_C_.._a_b");
}
#[test]
fn upstream_165_and_301_every_line_has_a_timestamp_and_direction() {
    let dir = tempfile::tempdir().unwrap();
    let files = SharedFiles::default();
    let mut opt = options();
    opt.timestamp = true;
    let mut j = Journal::new(opt, files.clone(), dir.path(), "COM7").unwrap();
    j.receive(b"one\r").unwrap();
    j.receive(b"\ntwo\n\nthree\r").unwrap();
    j.sent("four\r\nfive\nsix".into()).unwrap();
    j.finish().unwrap();
    let body = std::fs::read_to_string(&files.lock().unwrap().parts[0]).unwrap();
    let rows: Vec<_> = body
        .lines()
        .map(|line| {
            assert!(line.starts_with('['));
            line.split_once("] ").unwrap().1
        })
        .collect();
    assert_eq!(
        rows,
        ["RX one", "RX two", "RX ", "RX three", "TX four", "TX five", "TX six"]
    );
}
#[test]
fn names_and_memory_budget_do_not_change_saved_content() {
    use chrono::Local;
    let now = Local::now();
    let name = file_label("%C-%R-%hh%mm%ss-%fff", "/dev/ttyUSB4", "A/..:B", now);
    assert_eq!(name, format!("ttyUSB4-A_.._B-{}", now.format("%H%M%S-%3f")));
    let mut opts = options();
    opts.max_display_text = 1;
    let dir = tempfile::tempdir().unwrap();
    let mut j = Journal::new(opts, SharedFiles::default(), dir.path(), "demo").unwrap();
    j.push("x".repeat(1024 * 1024), false, "").unwrap();
    j.push("ok".into(), false, "").unwrap();
    j.flush().unwrap();
    assert_eq!(j.after(0).len(), 1);
    assert!(
        std::fs::metadata(&j.output.files.lock().unwrap().parts[0])
            .unwrap()
            .len()
            > 1024 * 1024
    );
}
#[test]
fn immediate_flush_writes_each_dirty_tick() {
    let dir = tempfile::tempdir().unwrap();
    let files = SharedFiles::default();
    let mut opts = options();
    opts.flush_ms = 0;
    opts.packet_ms = 0;
    let mut j = Journal::new(opts, files.clone(), dir.path(), "COM7").unwrap();
    j.receive(b"line\n").unwrap();
    let path = files.lock().unwrap().parts[0].clone();
    assert_eq!(std::fs::read_to_string(&path).unwrap(), "");
    assert!(!j.tick().unwrap());
    assert_eq!(std::fs::read_to_string(&path).unwrap(), "RX line\n");
    assert!(!j.tick().unwrap());
    assert_eq!(
        std::fs::metadata(&path).unwrap().len(),
        "RX line\n".len() as u64
    );
}
#[test]
fn timeout_change_preserves_pending_text() {
    let dir = tempfile::tempdir().unwrap();
    let mut j = Journal::new(options(), SharedFiles::default(), dir.path(), "fixture").unwrap();
    j.receive(b"partial").unwrap();
    let stream = &mut j.stream;
    stream.since = Instant::now() - Duration::from_secs(1);
    j.set_packet_timeout(0).unwrap();
    assert!(j.set_packet_timeout(60001).is_err());
    assert!(!j.tick().unwrap());
    j.set_packet_timeout(1).unwrap();
    assert!(j.tick().unwrap());
    assert_eq!(j.after(0)[0].text, "partial");
}
#[test]
fn split_crlf_and_clear_do_not_truncate_export() {
    let dir = tempfile::tempdir().unwrap();
    let files = SharedFiles::default();
    let mut j = Journal::new(options(), files.clone(), dir.path(), "COM7").unwrap();
    j.receive(&[0xe4, 0xb8]).unwrap();
    j.receive(&[0xad, 13]).unwrap();
    j.receive(b"\nprogress\rnext\n").unwrap();
    assert_eq!(j.after(1).len(), 2);
    j.clear().unwrap();
    j.output.limit = 7;
    j.sent("AT".into()).unwrap();
    j.receive(b"tail").unwrap();
    j.finish().unwrap();
    assert_eq!(j.after(0).len(), 2);
    let files = files.lock().unwrap();
    assert_eq!(files.parts.len(), 3);
    let parts: Vec<_> = files
        .parts
        .iter()
        .map(|p| (p.clone(), std::fs::metadata(p).unwrap().len()))
        .collect();
    drop(files);
    j.output.limit = 0;
    j.receive(b"late\n").unwrap();
    j.finish().unwrap();
    let mut out = vec![];
    export(&parts, &mut out, 0).unwrap();
    assert_eq!(
        String::from_utf8(out).unwrap(),
        "RX 中\nRX progress\nRX next\nTX AT\nRX tail\n"
    )
}
#[test]
fn pending_echo_survives_tx_and_utf8_boundaries_without_storage() {
    let dir = tempfile::tempdir().unwrap();
    let files = SharedFiles::default();
    let mut opts = options();
    opts.enabled = false;
    let mut journal = Journal::new(opts, files.clone(), dir.path(), "COM7").unwrap();
    let line = "中文🚀".repeat(7000);
    journal.receive(&line.as_bytes()[..512]).unwrap();
    journal.sent("AT".into()).unwrap();
    journal.receive(&line.as_bytes()[512..]).unwrap();
    journal.finish().unwrap();
    let rows = journal.after(0);
    assert_eq!(rows.len(), 3);
    assert!(rows[0].tx);
    assert_eq!(rows[1].text.clone() + &rows[2].text, line);
    assert!(files.lock().unwrap().parts.is_empty());
    assert!(dir.path().read_dir().unwrap().next().is_none());
}

#[test]
fn exporting_during_receive_does_not_insert_a_line_break() {
    let dir = tempfile::tempdir().unwrap();
    let files = SharedFiles::default();
    let mut journal = Journal::new(options(), files.clone(), dir.path(), "COM1").unwrap();
    journal.receive(b"first\npar").unwrap();
    let tail = journal.snapshot_tail().unwrap();
    assert_eq!(tail, "RX par\n");
    assert_eq!(journal.after(0).len(), 1);
    journal.receive(b"tial\n").unwrap();
    journal.finish().unwrap();
    let path = files.lock().unwrap().parts[0].clone();
    assert_eq!(
        std::fs::read_to_string(path).unwrap(),
        "RX first\nRX partial\n"
    );
}

#[test]
fn reject_source_and_hard_link() {
    let dir = tempfile::tempdir().unwrap();
    let raw = dir.path().join("original");
    let link = dir.path().join("alias");
    std::fs::write(&raw, b"before").unwrap();
    std::fs::hard_link(&raw, &link).unwrap();
    let files = Files {
        raw: Some(raw.clone()),
        parts: vec![],
        ..Default::default()
    };
    assert!(files.protects(&raw).unwrap());
    assert!(files.protects(&link).unwrap());
    assert_eq!(std::fs::read(raw).unwrap(), b"before")
}

#[test]
fn hidden_rows_still_reach_disk_and_tail() {
    let dir = tempfile::tempdir().unwrap();
    let files = SharedFiles::default();
    let mut j = Journal::new(options(), files.clone(), dir.path(), "test").unwrap();
    j.sent("first".into()).unwrap();
    j.show_log(false);
    j.receive(b"hidden\n").unwrap();
    assert!(j.after(1).is_empty());
    j.show_log(true);
    j.sent("last".into()).unwrap();
    j.finish().unwrap();
    let shown = j.after(0);
    assert_eq!(shown.len(), 2);
    assert_eq!(shown[1].seq, 2);
    assert!(shown[1].text.contains("last"));
    let (tail, truncated) = j.tail(10, 1024);
    assert!(!truncated && tail[1].contains("hidden"));
    assert!(std::fs::read_to_string(&files.lock().unwrap().parts[0])
        .unwrap()
        .contains("hidden"));
}

#[test]
fn hidden_rows_respect_capacity_and_clear() {
    let mut history = super::history::History::default();
    history.push("first".into(), false, "", 1);
    history.hidden = true;
    history.push("x".repeat(1024 * 1024), false, "", 1);
    assert_eq!(history.first_seq(), None);
    assert!(history.after(0).is_empty());
    assert!(history.tail(10, 1024 * 1024).1);
    history.clear();
    assert_eq!(history.tail(10, 1024), (vec![], false));
    history.push("hidden".into(), false, "", 1);
    history.hidden = false;
    history.push("next".into(), false, "", 1);
    assert_eq!(history.first_seq(), Some(2));
    assert_eq!(history.after(1)[0].text, "next");
    assert!(history.tail(10, 1024).1);
}
