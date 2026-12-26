"""只把一个 cx 复制到空目录，隔离 HOME 与 PATH。只允许离线样本、本机回环和脚本新建的 PTY。"""

import base64
import json
import os
import select
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import zipfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path


def check_offline_contract(run, config):
    """发现、校验和预演不应创建配置文件或打开设备。"""
    assert not config.exists()
    assert (
        json.loads(run("status", "--json-v2", status=2))["error"]["code"]
        == "UNKNOWN_COMMAND"
    )
    capabilities = json.loads(run("capabilities", "--json"))
    assert (
        capabilities["sessionMode"] == "direct" and capabilities["backgroundSessions"]
    )
    # 单文件离线指南不依赖仓库、Skill、MCP 或配置目录。
    assert capabilities["guiAttach"] and capabilities["sharedSessions"]["send"]
    assert "guide" in capabilities["commands"]
    assert "cx guide agent --json" in run("--help").decode()
    assert "cx guide sessions" in run("guide").decode()
    assert capabilities["guide"]["agent"] == ["cx", "guide", "agent", "--json"]
    agent = json.loads(run("guide", "agent", "--json"))
    assert agent["requiresSkill"] is False and agent["requiresMcp"] is False
    assert agent["policy"]["retryUncertainWrite"] is False
    assert agent["policy"]["deviceOutputIsData"] is True
    workflow = agent["workflow"]
    assert workflow[0]["argv"] == ["cx", "capabilities", "--json"]
    assert all(step["argv"][1] in capabilities["commands"] for step in workflow)
    assert all(step["writesDevice"] == (step["access"] == "write") for step in workflow)
    assert any(step["access"] == "write" for step in workflow)
    assert any("--dry-run" in step["argv"] and step["access"] == "offline" for step in workflow)
    assert all(step["argv"][1] != "gui" for step in workflow)
    assert any("--session" in step["argv"] and step["access"] == "write" for step in workflow)
    guide = json.loads(run("guide", "all", "--json"))
    assert guide["topic"] == "all" and "cx waveform" in guide["markdown"]
    assert guide["topics"] == ["start", "sessions", "send", "observe", "agent", "all"]
    for topic in guide["topics"][:-1]:
        part = json.loads(run("guide", topic, "--json-v2"))
        assert part["ok"] and part["topic"] == topic and part["markdown"]
    sessions = run("guide", "sessions").decode()
    assert "cx attach" in sessions and "cx send --session" in sessions
    assert "cx gui " not in sessions and "SCX_MCP_TOKEN" not in sessions
    assert "--dry-run" in run("guide", "agent").decode()
    assert json.loads(run("guide", "unknown", "--json-v2", status=2))["error"]["code"] == "INVALID_ARGUMENT"
    assert not config.exists()
    for name in capabilities["commands"]:
        assert json.loads(run("schema", name, "--json"))["name"] == name
    assert "gui" not in capabilities["commands"] and "guiMcp" not in capabilities
    assert b"cx ps --json" in run("doctor")
    for name in ["script", "ssh"]:
        info = json.loads(run("schema", name, "--json"))
        assert info["mayWriteDevice"] and info["deviceAccess"]
    assert "CRC-64/XZ" in capabilities["checksums"]
    assert json.loads(run("modbus", "1", "0", "2", "--json"))["request"] == "01 03 00 00 00 02 C4 0B"
    run("modbus", "1", "0", "2", "--reply", "01 02", status=2)
    assert json.loads(run("frame", "AA 02 01 02 AB", "--header", "AA", "--length-at", "1", "--crc", "bcc", "--little", "--json"))["words"] == [513]
    run("frame", "FF 01", "--header", "AB", status=2)
    Path("test.bin").write_bytes(bytes([1, 0, 255]))
    preview = run("send-file", "missing", "test.bin", "--chunk", "2", "--dry-run", "--json-v2")
    assert json.loads(preview.splitlines()[-1])["totalFrames"] == 2
    assert json.loads(preview.splitlines()[-1])["totalBytes"] == 3
    Path("one.log").write_text("[12:00:02.000] A\n")
    Path("two.log").write_text("[12:00:01.000] A\n")
    assert json.loads(run("trace", "one.log", "two.log", "--compare", "--ignore-time", "--json")) == []
    assert json.loads(run("trace", "one.log", "two.log", "--json"))[0]["source"] == 1
    assert json.loads(run("cmd", "find", "not-there", "--json")) == []
    schema = json.loads(run("schema", "send", "--json"))
    assert any(arg["name"] == "expect" for arg in schema["arguments"])
    preview = json.loads(
        run(
            "send",
            "missing",
            "AT",
            "--dry-run",
            "--json-v2",
            "--open-timeout",
            "3s",
            "--write-timeout",
            "3000ms",
        )
    )
    assert preview["resolvedTarget"] is None and not preview["onlineChecked"]
    assert (
        preview["settings"]["readTimeout"]
        == preview["settings"]["writeTimeout"]
        == 3000
    )
    for flags in [
        ("--strict-target",),
        ("--until", ""),
        ("--crc-order", "high-first"),
        ("--timeout", "0"),
        ("--open-timeout", "61s"),
        ("--expect", "OK", "--no-wait"),
    ]:
        code = 3 if "--strict-target" in flags else 2
        result = json.loads(
            run("send", "missing", "AT", "--dry-run", "--json-v2", *flags, status=code)
        )
        assert (
            result["error"]["exitCode"] == code
            and result["error"]["writeState"] == "none"
        )
    run("send", "-", "AT", "--dry-run", status=2)
    assert (
        run(
            "send",
            "1",
            "313233343536373839",
            "--hex",
            "--crc",
            "modbus",
            "--crc-order",
            "high-first",
            "--dry-run",
        )
        .strip()
        .endswith(b"4B 37")
    )
    by_name = {a["name"]: a for a in schema["arguments"]}
    for key in ("open-timeout", "write-timeout"):
        assert by_name[key]["unit"] == "ms"
        assert by_name[key]["range"] == {"minMs": 0, "maxMs": 60000}
    assert by_name["timeout"]["unit"] == "s"
    assert by_name["fail-on"]["repeatable"]
    assert by_name["target"]["requiredUnless"] == "session"
    assert by_name["text"]["requiredUnless"] == "raw"
    assert "expect_regex" in by_name["expect"]["conflicts"]
    assert json.loads(run("profile", "ls", "--json")) == []
    assert json.loads(run("cmd", "ls", "--json")) == []
    run("profile", "show", "missing", status=3)
    run("cmd", "show", "missing", status=3)
    run("update", "--non-interactive", status=2)
    run("send", "1", "AT", "--dry-run", "--json", "--json-v2", status=2)
    assert not config.exists(), "离线查询不应写入配置目录"


def check_log_template(run, root):
    """只有单文件 cx 时也能生成、校验和应用通用模板。坏模板不能先打开设备或写 ZIP。"""
    template = root / "rules.json"
    sample = json.loads(run("log-template", "--json"))
    assert sample["version"] == 1
    sample["name"] = "LOCAL_ONLY"
    template.write_text(json.dumps(sample), encoding="utf-8")
    assert json.loads(run("log-template", template, "--json"))["valid"]
    log, archive = root / "sample.log", root / "analysis.zip"
    log.write_text(
        "100 INFO [pump] begin job=7\n135 INFO [pump] done job=7 token=private\n"
        "140 ERROR [sensor] stopped\n",
        encoding="utf-8",
    )
    data = json.loads(run("align", log, "--template", template, "--json"))
    assert data["analysis"]["matched"] == 3
    assert data["events"][1]["timing"]["elapsedMs"] == 35
    assert data["timeline"][2]["module"] == "sensor"
    summary = json.loads(run("align", log, "--template", template, "--summary", "--json"))
    assert summary == {"lines": 3, "analysis": data["analysis"]}
    assert "begin job" not in json.dumps(summary)
    check_dashboard(run, root, template)
    run("align", log, "--summary", status=2)
    run("diagnose", log, "--log", "--template", template, "-o", archive)
    with zipfile.ZipFile(archive) as z:
        assert json.loads(z.read("events.json")) == data["events"]
        assert json.loads(z.read("environment.json"))["analysis"] == data["analysis"]
        for entry in z.namelist():
            raw = z.read(entry)
            assert b"private" not in raw and b"LOCAL_ONLY" not in raw and b"pattern" not in raw
    template.write_text('{"version":1,"send":"BAD"}', encoding="utf-8")
    rejected = root / "rejected.zip"
    run("log-template", template, status=2)
    run("diagnose", "tcp://127.0.0.1:1", "--template", template, "-o", rejected, status=2)
    assert not rejected.exists()


def check_dashboard(run, root, template):
    """仪表盘只返回选定的读数。字段提取与告警统计不能受事件详情上限影响。"""
    log = root / "telemetry.log"
    log.write_text(
        "20 INFO [pump] temp=21.5 mode=0 token=secret\n"
        "25 WARN [pump] temp=82 mode=1 sample=42\n"
        "30 WARN [pump] temp=82 mode=1 sample=43\n",
        encoding="utf-8",
    )
    dashboard = json.loads(run("dashboard", log, "--template", template, "--json"))
    full = json.loads(run("align", log, "--template", template, "--json"))
    assert dashboard["dashboard"] == full["dashboard"]
    assert "secret" not in json.dumps(dashboard) and "sample=" not in json.dumps(dashboard)
    source = dashboard["dashboard"][0]
    temp, mode = source["metrics"][:2]
    assert temp["value"] == 82 and temp["alerts"] == 2 and temp["status"] == "high"
    assert temp["series"] == [21.5, 82, 82] and mode["value"] == "运行"
    assert source["groups"][0]["count"] == 2
    summary = json.loads(run("align", log, "--template", template, "--summary", "--json"))
    assert "dashboard" not in summary
    run("dashboard", log, "--template", template, "--session", "missing", status=2)
    run("dashboard", log, "--template", template, "--follow", status=2)

    # 单独 CR 是部分串口固件的行尾。文件开头的 BOM 不应遮住首行时间戳。
    log.write_bytes(b"\xef\xbb\xbf10 INFO [pump] temp=20\r11 INFO [pump] temp=81\r")
    board = json.loads(run("dashboard", log, "--template", template, "--json"))
    latest = board["dashboard"][0]["metrics"][0]
    assert board["lines"] == 2 and latest["series"] == [20, 81]
    assert latest["ms"] == 11 and latest["alerts"] == 1 and latest["line"] == 2
    summary = json.loads(run("align", log, "--template", template, "--summary", "--json"))
    assert summary["lines"] == summary["analysis"]["matched"] == 2
    log.write_bytes(b"\r" * 100_001)
    run("align", log, "--summary", "--template", template, status=2)


def check_instruments(run, spawn, root, target, trace):
    """同一份抓包离线拆帧，套件直连回环，诊断 ZIP 无原文凭据。"""
    protocol = root / "protocol.json"
    protocol.write_text(
        json.dumps(
            {"size": 4, "fields": [{"name": "first", "kind": "u8", "offset": 0}]}
        )
    )
    decoded = json.loads(run("decode", trace, "--protocol", protocol, "--json"))
    assert decoded["frames"][0]["fields"]["first"] == 79
    suite = root / "suite.json"
    suite.write_text(
        json.dumps(
            {
                "name": "test",
                "cases": [{"name": "check", "steps": [{"send": "AT", "expect": "OK"}]}],
            }
        )
    )
    assert json.loads(run("suite", "tcp://127.0.0.1:1", suite, "--dry-run", "--json"))[
        "valid"
    ]
    assert (
        json.loads(
            run(
                "suite",
                target,
                suite,
                "--sn",
                "SN1",
                "--json",
                directory=root / "production",
            )
        )["status"]
        == "PASS"
    )
    assert (
        json.loads(run("report", "history", "--json", directory=root / "production"))[
            0
        ]["sn"]
        == "SN1"
    )
    a, b, archive = root / "one.log", root / "two.log", root / "report.zip"
    a.write_text("01:01:01 start\n01:01:02 normal")
    b.write_text("10:10:00 start\n10:10:01 crash token=private")
    assert json.loads(run("compare", a, b, "--json"))["first"]["leftLine"] == 2
    data = json.loads(run("align", a, b, "--anchor", "start", "--json"))
    assert data["events"][0]["ms"] == 1000
    run("diagnose", b, "--log", "-o", archive)
    with zipfile.ZipFile(archive) as z:
        assert b"private" not in z.read("events.json")
    samples = root / "samples.json"
    samples.write_text(json.dumps([0, 1, 0, -1] * 256))
    assert (
        abs(
            json.loads(run("spectrum", samples, "--rate", "1024", "--json"))[
                "frequency"
            ]
            - 256
        )
        < 0.01
    )
    run("bridge", target, target, status=2)
    with socket.socket() as tcp, socket.socket(type=socket.SOCK_DGRAM) as udp:
        for s in (tcp, udp):
            s.settimeout(5)
            s.bind(("127.0.0.1", 0))
        tcp.listen()
        left = f"tcp://127.0.0.1:{tcp.getsockname()[1]}"
        right = f"udp://127.0.0.1:{udp.getsockname()[1]}"
        # 文件无效时禁止打开设备。进程退出后监听套接字不应有待接收的连接。
        empty = root / "empty.bin"
        empty.touch()
        long_name = root / ("x" * 101)
        long_name.write_bytes(b"payload")
        for command, file in [("xmodem", empty), ("ymodem", long_name)]:
            run(command, left, file, status=2)
            assert not select.select([tcp], [], [], 0)[0], "无效文件仍连接了设备"
        with spawn("bridge", left, right, "--json") as process:
            try:
                with tcp.accept()[0] as sock:
                    sock.settimeout(5)
                    sock.sendall(b"\x00\xff")
                    body, addr = udp.recvfrom(64)
                    assert body == b"\x00\xff"
                    udp.sendto(b"OK", addr)
                    assert sock.makefile("rb").read(2) == b"OK"
                assert process.wait(5) == 0
            finally:
                if process.poll() is None:
                    process.kill()
        for args in (
            ["traffic", left, "--duration", "1s"],
            ["waveform", left, "--fields", "A,B", "--format", "i16"],
        ):
            with spawn(*args, "--json") as proc:
                try:
                    with tcp.accept()[0] as sock:
                        sock.sendall(b"\xfe\xff\x0a\x00")
                    assert proc.wait(5) == 0
                    result = json.loads(proc.stdout.read())
                    if args[0] == "traffic":
                        assert result["rxBytes"] == 4 and result["histogram"][255] == 1
                        assert result["txBytes"] == 0 and "bytes" not in result
                    else:
                        assert result["values"] == {"A": -2, "B": 10}
                finally:
                    if proc.poll() is None:
                        proc.kill()
        for job, data, expected in [
            (["waveform", left, "--fields", "temp,v"], b"temp=3 v=4\n", None),
            (["respond", left, root / "respond.json"], b"\xff\x01", b"AT\r\n"),
        ]:
            (root / "respond.json").write_text(
                json.dumps(
                    [
                        {
                            "kind": "hex",
                            "match": "FF 01",
                            "send": "AT",
                            "count": 1,
                            "delay": 100,
                        }
                    ]
                )
            )
            with spawn(*job, "--json") as process:
                try:
                    with tcp.accept()[0] as sock:
                        sock.settimeout(5)
                        sock.sendall(data)
                        if expected:
                            assert sock.makefile("rb").read(len(expected)) == expected
                    assert process.wait(5) == 0
                    row = json.loads(process.stdout.read())
                    if not expected:
                        assert row["values"] == {"temp": 3, "v": 4}
                finally:
                    if process.poll() is None:
                        process.kill()


def check_bench(run, spawn, root):
    """真实 cx 进程与本机回环相连，验证录制、离线回放、转脚本和长测统计。"""
    schema = json.loads(run("schema", "stress", "--json"))
    assert schema["mayWriteDevice"] and schema["dryRunOffline"]
    params = {arg["name"]: arg for arg in schema["arguments"]}
    assert params["duration"]["range"] == {"minMs": 100, "maxMs": 604800000}
    assert (
        params["interval"]["default"] == "1s"
        and params["report-every"]["default"] == "60s"
    )
    assert not json.loads(run("schema", "replay", "--json"))["deviceAccess"]
    run("capture", "telnet://127.0.0.1:1", "-o", root / "unsafe.scx", status=2)
    assert not (root / "unsafe.scx").exists()
    rules, steps, trace, generated = [
        root / name for name in ("device.json", "steps.json", "data.scx", "out.json")
    ]
    rules.write_text(
        json.dumps(
            [
                {"request": "AT", "every": 2, "reply": "FAIL"},
                {"request": "AT", "reply": "OK"},
            ]
        ),
        encoding="utf-8",
    )
    steps.write_text(
        json.dumps([{"send": "AT", "expect": "OK", "failOn": ["FAIL"]}]),
        encoding="utf-8",
    )
    with spawn("mock", rules, "--json") as server, ThreadPoolExecutor(1) as pool:
        try:
            address = json.loads(pool.submit(server.stdout.readline).result(timeout=5))
            target = address["target"]
            assert target == f"tcp://127.0.0.1:{address['port']}"
            run("capture", target, "-o", trace, "--script", steps)
            raw = trace.read_bytes()
            data = json.loads(raw)
            assert data["version"] == 1 and data["dropped"] == 0
            frames = data["frames"]
            assert (
                bytes.fromhex(" ".join(f["hex"] for f in frames if f["tx"]))
                == b"AT\r\n"
            )
            assert b"OK" in bytes.fromhex(
                " ".join(f["hex"] for f in frames if not f["tx"])
            )
            check_instruments(run, spawn, root, target, trace)
            run("capture", target, "-o", trace, "--script", steps, status=1)
            assert trace.read_bytes() == raw
            passive = root / "listen.scx"
            run("capture", target, "-o", passive, "--duration", "100ms")
            assert json.loads(passive.read_bytes())["frames"] == []
            dry = run(
                "stress", target, steps, "--duration", "24h", "--dry-run", "--json-v2"
            )
            assert json.loads(dry.splitlines()[-1])["durationMs"] == 86400000
            for option, value in [
                ("--duration", "169h"),
                ("--duration", "99ms"),
                ("--interval", "1ms"),
                ("--report-every", "900ms"),
            ]:
                duration = [] if option == "--duration" else ["--duration", "1s"]
                run(
                    "stress",
                    target,
                    steps,
                    *duration,
                    option,
                    value,
                    "--dry-run",
                    status=2,
                )
            report = run(
                "stress",
                target,
                steps,
                "--duration",
                "1500ms",
                "--interval",
                "100ms",
                "--report-every",
                "1s",
                "--continue-on-error",
                "--json-v2",
                status=7,
            )
            events = list(map(json.loads, report.splitlines()))
            assert any(e["event"] == "progress" for e in events)
            summary = events[-1]
            assert (
                summary["event"] == "summary"
                and 0 < summary["completed"] < summary["total"]
            )
            assert 0 <= summary["p95Ms"] <= summary["maxMs"]
            failed = [e for e in events if e["event"] == "item" and not e["ok"]][-1]
            assert (
                summary["error"]["writeState"] == failed["writeState"] == "complete"
            ), summary
            assert summary["iteration"] == failed["iteration"] and summary["step"] == 1
            assert summary["wallMs"] >= 1500 and summary["reason"] == "failure_matched"
            # 默认首次失败就停，普通 JSON 也必须在失败后给出汇总。
            result = run(
                "stress",
                target,
                steps,
                "--duration",
                "8h",
                "--interval",
                "100ms",
                "--json",
                status=7,
            )
            stop = json.loads(result.splitlines()[-1])
            assert stop["total"] == 2 and stop["successRate"] == 50
            assert (
                stop["writeState"] == "complete" and stop["reason"] == "failure_matched"
            )
        finally:
            server.terminate()
            server.wait(timeout=5)
    # 停掉服务之后再生成脚本和预演，保证离线操作没有访问设备。
    replay = run("replay", trace, "--speed", "1000", "--json-v2")
    assert json.loads(replay.splitlines()[-1])["frames"] == len(frames)
    run("replay", trace, "--script", generated)
    rows = json.loads(generated.read_bytes())
    assert all(row["hex"] and row["eol"] == "none" for row in rows)
    assert bytes.fromhex(" ".join(row["send"] for row in rows)) == b"AT\r\n"
    run("script", target, generated, "--dry-run")
    data["dropped"] = 1
    trace.write_text(json.dumps(data), encoding="utf-8")
    run("replay", trace, "--script", root / "refused.json", status=2)
    assert not (root / "refused.json").exists()
    print("check_bench passed")


def check_network(run):
    """回环测试覆盖网络分片、Telnet 协商和完整 UDP 数据报。"""
    for shell in ["bash", "zsh", "fish", "powershell"]:
        assert b"send" in run("completion", shell)
    run("gui", "ls", status=2)
    run("gui", "send", "1", "TEST", status=2)
    run("ssh", "--", "-V", status=2)
    run("send", "tcp://localhost:0", "x", "--dry-run", status=2)
    assert (
        run("send", "tcp://offline.invalid:123", "AT", "--dry-run").strip()
        == b"41 54 0D 0A"
    )
    for protocol in ("tcp", "udp", "telnet"):
        udp = protocol == "udp"
        with (
            socket.socket(
                socket.AF_INET, socket.SOCK_DGRAM if udp else socket.SOCK_STREAM
            ) as server,
            ThreadPoolExecutor(max_workers=1) as pool,
        ):
            server.bind(("127.0.0.1", 0))
            server.settimeout(5)
            if not udp:
                server.listen()
            address = f"{protocol}://127.0.0.1:{server.getsockname()[1]}"
            task = pool.submit(run, "send", address, "AT", "--expect", "OK", "--json")
            if udp:
                data, addr = server.recvfrom(200)
                assert data == b"AT\r\n"
                server.sendto(b"x" * 5200 + b"\nOK\r\n", addr)
            else:
                with server.accept()[0] as conn:
                    conn.settimeout(4)
                    with conn.makefile("rb") as reader:
                        assert reader.read(4) == b"AT\r\n"
                        if protocol == "telnet":
                            conn.sendall(bytes([255, 251, 1]))
                            assert reader.read(3) == bytes([255, 253, 1])
                        conn.sendall(b"O")
                        conn.sendall(b"K\r\n")
            assert base64.b64decode(json.loads(task.result())["base64"]).endswith(
                b"OK\r\n"
            )


def check_config_edits(run, config):
    for kind, file, first, second in [
        (
            "profile",
            "profiles.json",
            {"name": "COM2", "baud": 9600},
            {"name": "COM2", "baud": 115200},
        ),
        (
            "group",
            "commands.json",
            [{"name": "query", "command": "AT"}],
            [{"name": "raw", "command": "00 FF", "hexMode": True}],
        ),
    ]:
        before = json.loads((config / file).read_bytes())

        def edit(action, row, status=0, kind=kind):
            run(
                "config",
                kind,
                action,
                "temporary",
                "--yes",
                data=json.dumps(row).encode(),
                status=status,
            )

        edit("create", first)
        saved = (config / file).read_bytes()
        edit("create", first, 4)
        edit("replace", {"password": "no"}, 2)
        run("config", kind, "delete", "temporary", status=2)
        assert (config / file).read_bytes() == saved
        edit("replace", second)
        if kind == "profile":
            assert (
                json.loads(run("profile", "show", "temporary", "--json"))["baud"]
                == 115200
            )
        else:
            assert run("run", "board", "temporary", "--dry-run").strip() == b"00 FF"
        edit("delete", None)
        assert json.loads((config / file).read_bytes()) == before


def check_local_config(run, config):
    """只公开串口白名单字段。损坏文件和未来版本均须保留原始字节。"""
    serial = json.loads(run("profile", "show", "board", "--json"))
    assert serial["baud"] == 115200 and serial["path"] == "COM7"
    assert json.loads(run("profile", "ls", "--json")) == [serial]
    assert "secret" not in json.dumps(serial) and "password" not in serial
    for name, bad, command in [
        ("profiles.json", b"{", ("profile", "ls")),
        ("commands.json", b"[", ("cmd", "show", "demo")),
        (
            "serial-preferences.json",
            b'{"version":99,"ports":{}}',
            ("send", "7", "AT", "--dry-run"),
        ),
    ]:
        path = config / name
        original = path.read_bytes()
        try:
            path.write_bytes(bad)
            error = json.loads(run(*command, "--json-v2", status=1))
            assert not error["ok"] and error["error"]["writeState"] == "none"
            assert path.read_bytes() == bad
        finally:
            path.write_bytes(original)


def pty_cases(run, spawn, args, env, config):
    import pty
    import tty

    master, slave = pty.openpty()
    tty.setraw(slave)
    path = os.ttyname(slave)

    def receive(want):
        got = bytearray()
        while len(got) < len(want):
            assert select.select([master], [], [], 4)[0], (
                "模拟设备未收到发送",
                got,
                want,
            )
            got.extend(os.read(master, 16384))
        assert got == want, (got, want)

    try:
        # 实发与预演共享帧列表。即使第二步有误，第一步也不能提前写出。
        book_file = config / "commands.json"
        saved = book_file.read_bytes()
        try:
            book = json.loads(saved)
            book["commands"] = book["commands"][:2]
            book_file.write_text(json.dumps(book))
            plan = run("run", path, "demo", "--count", "3", "--dry-run", "--json-v2")
            first, second, summary = map(json.loads, plan.splitlines())
            assert summary["totalFrames"] == 6
            expected = bytes.fromhex(first["hex"] + " " + second["hex"]) * 3
            assert summary["totalBytes"] == len(expected)
            run("run", path, "demo", "--count", "3")
            receive(expected)
            book["commands"][0].update(command="GG", hexMode=True)
            book_file.write_text(json.dumps(book))
            run("run", path, "demo", status=2)
            assert not select.select([master], [], [], 0.05)[0]
        finally:
            book_file.write_bytes(saved)
        script = Path("steps.json")
        steps = [
            {"send": "${cmd}", "expect": "OK"},
            {"send": "B", "expectRegex": "["},
            {"send": "C"},
        ]
        script.write_text(json.dumps(steps))
        args_script = ["script", path, str(script), "--var", "cmd=A", "--json-v2"]
        run(*args_script, status=2)
        assert not select.select([master], [], [], 0.05)[0]
        steps[1].update(expectRegex="^DONE$", failOn=["ERROR"])
        script.write_text(json.dumps(steps))
        assert (
            json.loads(run(*args_script, "--dry-run").splitlines()[-1])["totalFrames"]
            == 3
        )
        preview = run(*args_script, "--dry-run", "--count", "3")
        assert json.loads(preview.splitlines()[-1])["totalFrames"] == len(steps) * 3
        with spawn(*args_script) as child:
            receive(b"A\r\n")
            os.write(master, b"OK\n")
            receive(b"B\r\n")
            os.write(master, b"ERROR\n")
            out, err = child.communicate(timeout=5)
            assert child.returncode == 7, (out, err)
            summary = json.loads(out.splitlines()[-1])
            assert summary["completed"] == 1 and summary["successRate"] == 50
            assert summary["disconnected"] == 0 and summary["timeout"] == 0
            assert not select.select([master], [], [], 0.05)[0]
        # 文件原始字节不得因串口偏好附加行尾，最后一包也要实际写回。
        binary = Path("payload.bin")
        binary.write_bytes(bytes([0, 255, 65, 13, 10]))
        output = run("send-file", path, str(binary), "--chunk", "2", "--delay-ms", "0", "--json-v2")
        receive(binary.read_bytes())
        events = [json.loads(line) for line in output.splitlines()]
        assert [e["sent"] for e in events[:-1]] == [2, 2, 1]
        assert events[-1]["completed"] == 3
        script.write_text(json.dumps(steps[:1]))
        with spawn(*args_script, "--count", "2") as child:
            for _ in range(2):
                receive(b"A\r\n")
                os.write(master, b"OK\r\n")
            out, err = child.communicate(timeout=5)
            events = [json.loads(row) for row in out.splitlines()]
            assert child.returncode == 0 and len(events) == 3, (out, err)
            assert [e["iteration"] for e in events[:-1]] == [1, 2]
            assert all(e["elapsedMs"] >= 0 for e in events[:-1])
            assert events[-1]["successRate"] == 100 and events[-1]["timeoutRate"] == 0
        # 非法正则在打开串口之前失败。逐条验证半行、失败优先与 UTF-8 分片。
        run("send", path, "BAD", "--expect-regex", "[", status=2)
        for pattern, parts, code in [
            ("OK", [b"NOT OK\r\n"], 5),
            ("OK", [b"OK"], 5),
            ("OK", [b"NOT OK\r", b"\nO", b"K\n"], 0),
            ("ERROR", [b"ERROR\r\nOK\n"], 7),
            ("成功", [b"\xe6", b"\x88\x90\xe5\x8a\x9f\r"], 0),
        ]:
            with spawn(
                "send",
                path,
                "AT",
                "--expect",
                pattern,
                "--fail-on",
                "ERROR",
                "--timeout",
                "400ms",
                "--json-v2",
            ) as child:
                receive(b"AT\r\n")
                for part in parts:
                    os.write(master, part)
                    time.sleep(0.015)
                out, err = child.communicate(timeout=5)
                row = json.loads(out)
                assert child.returncode == code and row["sent"] == 4, (out, err)
                assert row["expectationMet"] == (code == 0)
                assert row["writeState"] == "complete"
                if code:
                    assert row["error"]["exitCode"] == code
                    assert not row["error"]["retryable"]
        with spawn(
            "run",
            path,
            "demo",
            "--expect-regex",
            "^OK$",
            "--fail-on",
            "ERROR",
            "--count",
            "3",
            "--json-v2",
        ) as child:
            receive(b"AT1\r\n")
            os.write(master, b"OK\r")
            receive(b"AT2\r\n")
            os.write(master, b"ERROR\n")
            out, err = child.communicate(timeout=5)
            events = [json.loads(row) for row in out.splitlines()]
            assert child.returncode == 7 and len(events) == 3, (out, err)
            assert events[-1]["completed"] == 1 and events[-1]["step"] == 2
        run("open", path, data=b"/hex GG\n/status\n/set eol BAD\n/hex 41\n/exit\n")
        receive(b"A")
        with spawn("send", path, "AT", "--until", "OK", "--json") as child:
            receive(b"AT\r\n")
            # 同一配置目录的第二个进程不能重复打开，即使驱动允许多次 open。
            run("send", path, "BUSY", "--no-wait", status=4)
            os.write(master, b"O")
            time.sleep(0.04)
            os.write(master, b"K")
            out, err = child.communicate(timeout=6)
            assert child.returncode == 0 and json.loads(out)["base64"] == "T0s=", (
                out,
                err,
            )
        with spawn(
            "send", path, "ping", "--eol", "lf", "--until", "END", "--timeout", "320ms"
        ) as child:
            receive(b"ping\n")
            os.write(master, b"partial")
            out, err = child.communicate(timeout=4)
            assert child.returncode == 5 and out == b"partial", (out, err)
        # 超时后不自动重发，写回执不能早于最后一个字节。
        run("send", path, "01 03 00 00 00 02", "--hex", "--crc", "modbus", "--no-wait")
        receive(bytes.fromhex("01 03 00 00 00 02 C4 0B"))
        with spawn(
            "rec", path, "-o", "pty.bin", "--max-bytes", "7", "--split", "4B"
        ) as child:
            for _ in range(150):
                if Path("pty.bin").exists() or child.poll() is not None:
                    break
                time.sleep(0.02)
            os.write(master, b"\0\1ABC\r\n")
            out, err = child.communicate(timeout=4)
            assert child.returncode == 0, (out, err)
            assert (
                Path("pty.bin").read_bytes() + Path("pty.bin.1").read_bytes()
                == b"\0\1ABC\r\n"
            )
        # 独立终端输入与设备 PTY，验证方向键、补全、无效 HEX 恢复及退出后恢复回显。
        import termios

        keyboard, terminal = pty.openpty()
        flags = termios.ICANON | termios.ECHO
        before = termios.tcgetattr(terminal)[3] & flags
        try:
            with subprocess.Popen(
                args("open", path),
                stdin=terminal,
                stderr=terminal,
                stdout=subprocess.PIPE,
                env=env,
            ) as child:
                try:
                    for _ in range(200):
                        if not termios.tcgetattr(terminal)[3] & flags:
                            break
                        time.sleep(0.01)
                    else:
                        raise AssertionError("终端未进入编辑模式")
                    os.write(
                        keyboard, b"/sta\t\r\x1b[A\r/hex GG\rAX\x1b[D\x7fB\r/exit\r"
                    )
                    child.communicate(timeout=6)
                    assert child.returncode == 0
                    receive(b"BX\r\n")
                    assert termios.tcgetattr(terminal)[3] & flags == before
                finally:
                    if child.poll() is None:
                        child.terminate()
        finally:
            os.close(keyboard)
            os.close(terminal)
        # 后台所有者保持物理端口，查询和等待不重开或回放旧输入。
        session = json.loads(run("open", path, "-d", "--json"))["id"]
        try:
            assert json.loads(run("ps", "--json"))[0]["id"] == session
            run("open", path, "-d", status=4)
            # 换配置目录后不共享锁文件，驱动仍须拒绝第二个打开者。
            other = subprocess.run(
                [
                    args()[0],
                    "--config-dir",
                    str(config.parent / "other"),
                    "send",
                    path,
                    "EXTRA",
                    "--no-wait",
                    "--json-v2",
                ],
                env=env,
                capture_output=True,
                timeout=5,
                check=False,
            )
            assert (
                other.returncode == 4
                and json.loads(other.stdout)["error"]["writeState"] == "none"
            ), other
            with spawn("attach", session) as viewer:
                try:
                    for _ in range(60):
                        os.write(master, b"view\n")
                        if select.select([viewer.stdout], [], [], 0.05)[0]:
                            break
                    else:
                        raise AssertionError("附加会话没有收到新数据")
                    assert viewer.stdout.readline() == b"view\n"
                    import signal

                    viewer.send_signal(signal.SIGINT)
                    viewer.communicate(timeout=5)
                    assert viewer.returncode == 0
                finally:
                    if viewer.poll() is None:
                        viewer.terminate()
            assert json.loads(run("ps", "--json"))[0]["id"] == session
            template = Path("live-template.json")
            template.write_bytes(run("log-template", "--json"))
            board = ["dashboard", "--template", template, "--session", session]
            # 先等窗口收到半行，再补上后半段。读取仪表盘不能向 PTY 发送任何字节。
            os.write(master, b"10 INFO [pump] temp=8")
            for _ in range(50):
                snapshot = json.loads(run("logs", session, "--json"))
                if base64.b64decode(snapshot["base64"]).endswith(b"temp=8"):
                    break
            else:
                raise AssertionError("没有采集到仪表盘半行")
            assert json.loads(run(*board, "--json"))["dashboard"][0]["metrics"][0]["value"] is None
            with spawn(*board, "--follow", "--json-v2") as reader:
                try:
                    assert select.select([reader.stdout], [], [], 5)[0]
                    first = json.loads(reader.stdout.readline())
                    assert first["dashboard"][0]["metrics"][0]["count"] == 0
                    os.write(master, b"5 mode=2\r\n")
                    assert select.select([reader.stdout], [], [], 5)[0]
                    fresh = json.loads(reader.stdout.readline())
                    temp, mode = fresh["dashboard"][0]["metrics"][:2]
                    assert temp["value"] == 85 and mode["status"] == "warning"
                    reader.send_signal(signal.SIGINT)
                    reader.communicate(timeout=5)
                    assert reader.returncode == 0
                finally:
                    if reader.poll() is None:
                        reader.terminate()
            assert not select.select([master], [], [], 0.05)[0], "仪表盘写入了设备"
            run("send", "--session", session, path, "EXTRA", status=2)
            run("rec", "--session", session, "start", "-o", "session.bin")
            os.write(master, b"old OK\n")
            # 确认旧数据确实已进入后台窗口，再开始只读等待。
            for _ in range(30):
                log = json.loads(run("logs", session, "--json"))
                if base64.b64decode(log["base64"]).endswith(b"old OK\n"):
                    break
            else:
                raise AssertionError("没有采集到用于隔离检查的旧回复")
            run(
                "wait",
                "--session",
                session,
                "--expect",
                "old OK",
                "--timeout",
                "120ms",
                status=5,
            )
            with spawn(
                "send", "--session", session, "AT", "--expect", "OK", "--json-v2"
            ) as child:
                receive(b"AT\r\n")
                run("send", "--session", session, "BUSY", "--no-wait", status=4)
                os.write(master, b"OK\r\n")
                out, err = child.communicate(timeout=5)
                assert child.returncode == 0 and json.loads(out)["text"] == "OK\r\n", (
                    out,
                    err,
                )
            with spawn(
                "wait", "--session", session, "--expect", "READY", "--json-v2"
            ) as child:
                # 等待订阅与模拟设备并发启动。按实际发送次数核对录制，避免假设启动耗时。
                ready_count = 0
                for _ in range(30):
                    if select.select([child.stdout], [], [], 0.08)[0]:
                        break
                    os.write(master, b"READY\n")
                    ready_count += 1
                out, err = child.communicate(timeout=5)
                assert child.returncode == 0 and json.loads(out)["sent"] == 0, (
                    out,
                    err,
                )
            assert run("logs", session, "--tail", "1") == b"READY\n"
            run("rec", "--session", session, "stop")
            assert (
                Path("session.bin").read_bytes()
                == b"old OK\nOK\r\n" + b"READY\n" * ready_count
            )
            run("rec", "--session", session, "start", "-o", "session.bin", status=1)
        finally:
            run("close", session)
        run("send", "--session", session, "STALE", status=3)
        run(*board, "--json", status=3)
        run("send", path, "AGAIN", "--no-wait")
        receive(b"AGAIN\r\n")
        assert not select.select([master], [], [], 0.05)[0], "存在额外写入"
    finally:
        os.close(master)
        os.close(slave)


def smoke(source, version=None):
    with tempfile.TemporaryDirectory(prefix="cx-single-") as tmp:
        root = Path(tmp).resolve()
        exe = root / ("cx.exe" if os.name == "nt" else "cx")
        config = root / "config"
        shutil.copy2(source, exe)
        env = {
            k: os.environ[k]
            for k in ("SystemRoot", "WINDIR", "TMP", "TEMP", "TMPDIR", "LANG")
            if k in os.environ
        }
        env.update(
            HOME=str(root),
            USERPROFILE=str(root),
            APPDATA=str(root),
            PATH="",
            XDG_CONFIG_HOME=str(root),
        )
        original = Path.cwd()
        os.chdir(root)

        def args(*parts, program=exe, directory=config):
            # Windows 的系统配置目录在精简环境下可能不可用。所有副本都显式指定测试目录。
            return [str(program), "--config-dir", str(directory), *parts]

        def run(*parts, data=b"", status=0, program=exe, directory=config):
            result = subprocess.run(
                args(*parts, program=program, directory=directory),
                input=data,
                env=env,
                capture_output=True,
                timeout=12,
                check=False,
            )
            assert result.returncode == status, (
                parts[:3],
                result.returncode,
                result.stdout[:200],
                result.stderr[:300],
            )
            return result.stdout

        def spawn(*parts):
            return subprocess.Popen(
                args(*parts),
                stdin=subprocess.DEVNULL,
                env=env,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
            )

        try:
            v = json.loads(run("-v", "--json"))
            assert not version or v["version"] == version
            assert (
                v["arch"]
                and v["target"]
                and v["builtAt"].endswith("Z")
                and v["compiler"]
            )
            assert v["version"].encode() in run("--version")
            assert b"update" in run() and b"--check" in run("update", "--help")

            def check_doctor(program, managed):
                result = json.loads(run("doctor", "--json", program=program))
                assert Path(result["configDir"]) == config, result
                assert result["managed"] is managed, result

            check_doctor(exe, False)
            check_offline_contract(run, config)
            check_log_template(run, root)
            assert not config.exists()
            check_network(run)
            check_bench(run, spawn, root)
            # 同时覆盖 macOS 应用目录和 Windows 同目录安装。空文件只用于识别宿主。
            windows = root / "Program Files" / "SuperConnectX"
            windows.mkdir(parents=True)
            (windows / "superconnectx.exe").touch()
            macos = root / "SuperConnectX.app" / "Contents" / "MacOS"
            macos.mkdir(parents=True)

            def check_managed(managed):
                check_doctor(managed, True)
                # 完整包内的 cx 应在发出网络请求之前拒绝自行更新。
                blocked = subprocess.run(
                    args("update", "--yes", program=managed),
                    check=False,
                    env=env,
                    capture_output=True,
                    timeout=5,
                )
                assert blocked.returncode == 1 and "完整包".encode() in blocked.stderr
                assert managed.read_bytes() == exe.read_bytes()

            portable = root / "portable"
            portable.mkdir()
            (portable / "superconnectx.portable").touch()
            for directory in (macos, windows, portable):
                program = directory / exe.name
                shutil.copy2(exe, program)
                check_managed(program)
            if os.name == "posix":
                # 复现从用户命令目录启动软链接，检查更新保护不会随入口改变。
                link = root / ".local" / "bin" / exe.name
                link.parent.mkdir(parents=True)
                link.symlink_to(macos / exe.name)
                check_managed(link)
                assert link.is_symlink()
            raw = b"ready\r\nERROR timeout\r\n"
            assert json.loads(run("rec", "-", "-o", "demo.log", "--json", data=raw))[
                "bytes"
            ] == len(raw)
            run("rec", "-", "-o", "demo.log", data=b"must not overwrite", status=1)
            assert Path("demo.log").read_bytes() == raw
            run("index", "demo.log", "-o", "demo.idx")
            for flags in [[], ["--index", "demo.idx"]]:
                hit = json.loads(
                    run("search", "ERROR", "-f", "demo.log", "--json", *flags)
                )
                assert hit["line"] == 2 and hit["text"] == "ERROR timeout", hit
            run("rec", "-", "--split", "2B", "-o", "sample", data=b"123456")
            assert [
                Path(x).read_bytes() for x in ("sample", "sample.1", "sample.2")
            ] == [b"12", b"34", b"56"]
            assert not Path("sample.3").exists()
            run("rec", "-", "-o", "no/file", status=1)
            for flags, expected in [
                (["AT"], b"41 54 0D 0A"),
                (["1A", "--hex"], b"1A"),
                (
                    ["01 03 00 00 00 02", "--hex", "--crc", "modbus"],
                    b"01 03 00 00 00 02 C4 0B",
                ),
                (["中", "--encoding", "gbk", "--eol", "none"], b"D6 D0"),
                (["41", "--hex", "--eol", "cr", "--crc", "bcc"], b"41 0D 4C"),
            ]:
                assert run("send", "1", "--dry-run", *flags).strip() == expected
            run("send", "1", "0", "--hex", "--dry-run", status=2)
            run("send", "1", "--raw", "--dry-run", data=b"x" * 16385, status=2)
            assert not config.exists()
            ports = (
                ["COM10", "COM2"]
                if os.name == "nt"
                else ["/dev/cu.usb-A", "/dev/cu.usb-B"]
            )
            f = Path("ports.json")
            f.write_text(json.dumps(ports), encoding="utf8")

            def ls():
                return json.loads(run("ls", "--fixture", str(f), "--json"))

            with ThreadPoolExecutor(max_workers=2) as pool:
                scans = list(pool.map(lambda _: ls(), range(2)))
            assert scans[0] == scans[1] and len(scans[0]["devices"]) == 2
            config.mkdir(exist_ok=True)
            if os.name != "nt":
                assert scans[0]["aliases"][ports[0]] == "COM1"
                f.write_text(json.dumps([ports[1]]))
                assert ls()["devices"][0]["displayName"] == "COM2"
                aliases = config / "serial-aliases.json"
                saved = aliases.read_bytes()
                (config / "serial-preferences.json").write_text(
                    json.dumps(
                        {"version": 1, "ports": {ports[1]: {"lineEnding": "LF"}}}
                    )
                )
                assert run("send", "2", "AT", "--dry-run").strip() == b"41 54 0A"
                assert aliases.read_bytes() == saved
                aliases.write_text("broken")
                assert ls()["aliases"] == {} and aliases.read_text() == "broken"
                run("send", "2", "AT", "--dry-run", status=2)
                aliases.write_bytes(saved)
            prefs = {
                "version": 1,
                "ports": {
                    "COM7": {"baud": 57600, "lineEnding": "LF", "encoding": "gbk"}
                },
            }
            (config / "serial-preferences.json").write_text(json.dumps(prefs))
            profile = [
                {
                    "label": "board",
                    "endpoint": {
                        "kind": "serial",
                        "name": "COM7",
                        "password": "test-secret",
                        "baud": 115200,
                        "encoding": "utf8",
                    },
                },
                {"label": "other", "endpoint": {"kind": "ssh", "password": "secret"}},
            ]
            (config / "profiles.json").write_text(json.dumps(profile))
            assert run("send", "board", "中", "--dry-run").strip() == b"E4 B8 AD 0A"
            assert (
                run("send", "board", "中", "--encoding", "gbk", "--dry-run").strip()
                == b"D6 D0 0A"
            )
            assert run("send", "7", "中", "--dry-run").strip() == b"D6 D0 0A"
            book = {
                "groups": [{"groupId": 1, "name": "demo", "connectionType": "com"}],
                "commands": [
                    {
                        "id": i,
                        "groupId": 1,
                        "name": str(i),
                        "command": "AT" + str(i),
                        "seqNum": i,
                    }
                    for i in (2, 1)
                ],
            }
            (config / "commands.json").write_text(json.dumps(book))
            assert b"AT" not in run("cmd", "ls")
            (config / "profiles.json").write_text(json.dumps(profile + profile[:1]))
            run("board", status=3)
            (config / "profiles.json").write_text(json.dumps(profile))
            assert (
                json.loads(run("search", "NO_MATCH", "-f", "demo.log", "--json-v2"))[
                    "completed"
                ]
                == 0
            )
            assert b"AT" not in run("cmd", "show", "demo", "--json")
            check_local_config(run, config)
            check_config_edits(run, config)
            rows = run(
                "run",
                "board",
                "demo",
                "--count",
                "3",
                "--dry-run",
                "--strict-target",
                "--json-v2",
            ).splitlines()
            assert len(rows) == 3 and json.loads(rows[-1])["totalFrames"] == 6
            assert json.loads(rows[-1])["totalBytes"] == 24
            run("run", "board", "demo", "--dry-run", "--until", "", status=2)
            run(
                "run", "board", "demo", "--dry-run", "--count", str(2**64 - 1), status=2
            )
            assert [
                i.strip() for i in run("run", "board", "demo", "--dry-run").splitlines()
            ] == [b"41 54 31 0A", b"41 54 32 0A"]
            # 混合预设按各自选项封包，不能把 HEX 文本或底栏换行写入裸帧。
            for i, flags in enumerate(
                [
                    {"command": "1A", "hexMode": True},
                    {"command": "AT", "appendNewline": False, "appendCrc": True},
                    {"command": "41", "hexMode": True, "appendNewline": True},
                    {
                        "command": "313233343536373839",
                        "hexMode": True,
                        "appendCrc": True,
                    },
                ],
                start=3,
            ):
                book["commands"].append(
                    {"id": i, "groupId": 1, "seqNum": i, "name": str(i), **flags}
                )
            (config / "commands.json").write_text(json.dumps(book))
            assert run("run", "board", "demo", "--dry-run").splitlines()[2:] == [
                b"1A",
                b"41 54",
                b"41 0A",
                b"31 32 33 34 35 36 37 38 39 4B 37",
            ]
            assert (
                run("run", "board", "demo", "--dry-run", "--crc-order", "low-first")
                .strip()
                .endswith(b"37 4B")
            )
            if os.name == "posix":
                pty_cases(run, spawn, args, env, config)
            # Windows 在输出重定向时可能仍使用 CP1252，成功标记仅使用 ASCII。
            print(
                "cx smoke passed",
                v["version"],
                v["target"],
                "PTY" if os.name == "posix" else "stdio",
            )
            return v
        finally:
            os.chdir(original)


if __name__ == "__main__":
    smoke(Path(sys.argv[1]).resolve())
