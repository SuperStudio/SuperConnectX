"""只把一个 cx 复制到空目录，隔离 HOME 与 PATH。只允许离线样本和脚本新建的 PTY。"""

import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path


def pty_cases(run, spawn):
    import pty
    import select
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

        def args(*parts, program=exe):
            # Windows 的系统配置目录在精简环境下可能不可用。所有副本都显式指定测试目录。
            return [str(program), "--config-dir", str(config), *parts]

        def run(*parts, data=b"", status=0, program=exe):
            result = subprocess.run(
                args(*parts, program=program),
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

            for directory in (macos, windows):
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
            assert [
                i.strip() for i in run("run", "board", "demo", "--dry-run").splitlines()
            ] == [b"41 54 31 0A", b"41 54 32 0A"]
            if os.name == "posix":
                pty_cases(run, spawn)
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
