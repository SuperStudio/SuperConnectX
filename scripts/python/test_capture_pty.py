"""用系统伪终端验证串口驱动、分片和信号退出，不接触实体设备。"""
import json
import os
import pathlib
import pty
import select
import signal
import subprocess
import sys
import tempfile
import time


def run_capture(root, mode):
    master, slave = pty.openpty()
    output = root / mode
    data = bytes(range(256)) * 8
    options = {
        "split": ["--max-bytes", str(len(data)), "--split-bytes", "1024"],
        "timeout": ["--seconds", "1"],
        "signal": [],
    }[mode]
    proc = subprocess.Popen(
        [sys.argv[1], "record", "--port", os.ttyname(slave), "--output", str(output), *options],
        stdout=subprocess.PIPE, stderr=subprocess.PIPE,
    )
    try:
        # 必须等串口完成初始化，提前写入可能被终端行规程处理。
        assert select.select([proc.stderr], [], [], 8)[0], "等待串口初始化超时"
        ready = proc.stderr.readline().decode()
        assert "采集已就绪" in ready, ready
        if mode != "timeout":
            assert os.write(master, data) == len(data)
        if mode == "signal":
            deadline = time.monotonic() + 5
            while output.stat().st_size < len(data) and time.monotonic() < deadline:
                time.sleep(0.01)
            proc.send_signal(signal.SIGINT)
        stdout, stderr = proc.communicate(timeout=8)
        assert proc.returncode == 0, stderr
        expected = b"" if mode == "timeout" else data
        actual = output.read_bytes()
        if mode == "split":
            actual += (root / "split.1").read_bytes()
        assert actual == expected, (mode, len(actual))
        assert json.loads(stdout)["bytes"] == len(expected)
    finally:
        if proc.poll() is None:
            proc.kill()
            proc.wait()
        os.close(slave)
        os.close(master)


with tempfile.TemporaryDirectory(prefix="scx-pty-") as directory:
    for scenario in ("split", "timeout", "signal"):
        run_capture(pathlib.Path(directory), scenario)
print("伪终端分片、超时、Ctrl+C 测试通过")
