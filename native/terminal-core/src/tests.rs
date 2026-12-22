use super::*;

#[test]
fn size_reports_the_grid_after_clamping() {
    let mut vt = EmbeddedTerminal::new();
    assert_eq!(vt.size(), (80, 24));
    vt.resize(0, 0);
    assert_eq!(vt.size(), (2, 1));
    vt.resize(4096, 2048);
    assert_eq!(vt.size(), (512, 256));
}

#[test]
fn search_scrolls_history_and_preserves_wide_and_wrapped_text() {
    let mut vt = EmbeddedTerminal::new();
    vt.resize(8, 3);
    vt.write("中Ab.[0]xyz\r\n第二行\r\n第三行\r\n第四行\r\nAB".as_bytes());
    assert_eq!(vt.find("ab", false, 0).unwrap(), (0, 2));
    assert!(vt.render_frame().offset > 0);
    assert_eq!(vt.highlight(), Some([2, 3]));
    assert_eq!(vt.visible_hits(), vec![[2, 3]]);
    assert_eq!(vt.find("ab", false, -1).unwrap(), (1, 2));
    assert_eq!(vt.find("Ab", true, 1).unwrap(), (0, 1));
    assert_eq!(vt.find("[0]xy", true, 0).unwrap(), (0, 1));
    assert_eq!(vt.find("中", true, 0).unwrap(), (0, 1));
    assert_eq!(vt.find("ab", true, 0).unwrap(), (0, 0));
    assert_eq!(vt.highlight(), None);
    assert!(vt.visible_hits().is_empty());
    assert!(vt.find("a\nb", true, 0).is_err());
}
#[test]
fn word_and_regex_use_the_same_boundaries_for_selection_and_paint() {
    let mut vt = EmbeddedTerminal::new();
    vt.write(b"ALERT ALERTS alert x_ALERT\r\nline-159 line-160");
    assert_eq!(
        vt.find_with("ALERT", false, 0, true, false).unwrap(),
        (0, 2)
    );
    assert_eq!(vt.visible_hits(), vec![[0, 4], [13, 17]]);
    assert_eq!(
        vt.find_with("line-15[0-9]", true, 0, false, true).unwrap(),
        (0, 1)
    );
    assert!(vt.find_with("[", true, 0, false, true).is_err());
    assert!(vt.visible_hits().is_empty());
}
#[test]
fn all_visible_hits_are_marked_and_cleared() {
    let mut vt = EmbeddedTerminal::new();
    vt.write(b"Ab ab\r\nAB");
    assert_eq!(vt.find("ab", false, 1).unwrap(), (1, 3));
    assert_eq!(vt.visible_hits(), vec![[0, 1], [3, 4], [80, 81]]);
    assert_eq!(vt.highlight(), Some([3, 4]));
    vt.find("", false, 0).unwrap();
    assert!(vt.visible_hits().is_empty());
}
#[test]
fn only_soft_wraps_join_on_copy() {
    let mut vt = EmbeddedTerminal::new();
    vt.resize(5, 4);
    vt.write(b"123456\r\n789");
    assert_eq!(vt.wrapped_rows(), vec![0]);
}

#[test]
fn disabling_wrap_overwrites_last_column() {
    let mut vt = EmbeddedTerminal::new();
    vt.resize(4, 2);
    vt.set_wrap(false);
    vt.write(b"ABCDE");
    assert!(vt.text(-1, -1).contains("ABCE"));
}
#[test]
fn fragmented_unicode_and_modes() {
    let mut vt = EmbeddedTerminal::new();
    for byte in "\x1b[31m中🚀".bytes() {
        vt.write(&[byte]);
    }
    let frame = vt.render_frame();
    assert!(frame.text.contains("中🚀"));
    assert_eq!(frame.spans[3], 1);
    assert_eq!(
        frame.spans.last().copied(),
        Some(frame.text.encode_utf16().count() as u32)
    );
    let flags = vt.write(b"\x1b[?1h\x1b[?2004h\x1b[?1049h");
    assert!(flags.app_cursor && flags.bracketed && flags.alternate);
    vt.write(b"\x1b[?1049l");
    assert!(vt.text(-1, -1).contains("中🚀"));
}

#[test]
fn automatic_history_formula_uses_grid_width_and_clamps() {
    assert_eq!(auto_history_lines(30, 100), 10_000);
    assert_eq!(auto_history_lines(30, 20), 10_000);
    let wide = auto_history_lines(30, 512);
    assert!((1_000..10_000).contains(&wide));
    assert!(auto_history_lines(30, 100) > wide);
    assert_eq!(auto_history_lines(0, 100), 1_000);
    assert_eq!(auto_history_lines(1, 100), 1_000);
    assert!(auto_history_lines(100, 512) > wide);
    assert!(auto_history_lines(100, 512) <= 10_000);
    assert_eq!(auto_history_lines(u32::MAX, 512), 10_000);
    // 与 resize 相同的列数约束，避免异常列宽放大或除零。
    assert_eq!(auto_history_lines(30, 0), auto_history_lines(30, 2));
    assert_eq!(auto_history_lines(30, 4096), auto_history_lines(30, 512));
}

#[test]
fn automatic_history_budget_resizes_and_trims_history() {
    let mut vt = EmbeddedTerminal::with_scrollback(-1, 30).unwrap();
    assert_eq!(vt.history_limit(), 10_000);
    vt.resize(40, 4);
    vt.write(&b"x\r\n".repeat(12_000));
    vt.scroll(200_000);
    assert_eq!(vt.render_frame().offset, 10_000);
    let wide = auto_history_lines(30, 512);
    vt.resize(512, 4);
    assert_eq!(vt.history_limit(), wide);
    vt.scroll(200_000);
    assert_eq!(vt.render_frame().offset, wide);
    // 变宽后继续写入不能重新突破预算。
    vt.write(&b"y\r\n".repeat(5_000));
    vt.scroll(200_000);
    assert_eq!(vt.render_frame().offset, wide);
    vt.resize(40, 4);
    assert_eq!(vt.history_limit(), 10_000);
}

#[test]
fn explicit_history_tiers_ignore_resize_and_auto_mode_can_be_restored() {
    for limit in [0i32, 1_000, 3_000, 10_000] {
        let mut vt = EmbeddedTerminal::with_scrollback(limit, 30).unwrap();
        assert_eq!(vt.history_limit(), limit as u32);
        vt.resize(512, 24);
        assert_eq!(vt.history_limit(), limit as u32);
    }
    for history in [-2, -100, 1, 500, 50_000] {
        assert!(EmbeddedTerminal::with_scrollback(history, 30).is_err());
    }
    let mut vt = EmbeddedTerminal::with_history(3_000);
    vt.set_scrollback(-1, 30).unwrap();
    assert_eq!(vt.history_limit(), 10_000);
    vt.resize(512, 24);
    assert_eq!(vt.history_limit(), auto_history_lines(30, 512));
    vt.set_scrollback(1_000, 30).unwrap();
    assert_eq!(vt.history_limit(), 1_000);
    vt.resize(40, 24);
    assert_eq!(vt.history_limit(), 1_000);
    assert!(vt.set_scrollback(500, 30).is_err());
    assert_eq!(vt.history_limit(), 1_000);
}

#[test]
fn bounded_history() {
    for limit in [0, 1000, 3000, 10000, 50000] {
        let mut vt = EmbeddedTerminal::with_history(limit);
        vt.resize(8, 2);
        vt.write(&b"x\r\n".repeat(11000));
        vt.scroll(200_000);
        assert_eq!(vt.render_frame().offset, limit.min(10999));
        vt.clear();
        assert_eq!(vt.render_frame().offset, 0);
    }
}
#[test]
fn settings_after_first_packet() {
    let mut vt = EmbeddedTerminal::new();
    vt.resize(20, 3);
    vt.write(b"first\r\nsecond\r\nthird\r\nlast\x1b[?1h");
    vt.set_history(0);
    vt.scroll(10);
    assert_eq!(vt.render_frame().offset, 0);
    assert!(vt.render_frame().text.contains("last"));
    assert!(vt.write(b"!").app_cursor);
}
#[test]
fn history_and_reset() {
    let mut vt = EmbeddedTerminal::new();
    vt.resize(12, 2);
    vt.write(b"first\r\nsecond\r\nthird");
    vt.scroll(1);
    assert_eq!(vt.render_frame().offset, 1);
    vt.scroll(0);
    assert!(vt.render_frame().text.contains("third"));
    vt.clear();
    assert!(vt.text(-1, -1).trim().is_empty());
}
