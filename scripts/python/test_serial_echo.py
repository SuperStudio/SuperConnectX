"""复现 Linux WebKit 测试准备时间超过 30 秒的场景，只使用子进程自建的 PTY。"""

import os
import re
import select
import subprocess
import sys
import time
from pathlib import Path

fixture = Path(__file__).with_name("serial_echo.py")
with subprocess.Popen(
    [sys.executable, "-B", str(fixture)], stdin=subprocess.PIPE, stdout=subprocess.PIPE
) as child:
    try:
        assert select.select([child.stdout], [], [], 5)[0], "伪串口未就绪"
        port = os.fsdecode(child.stdout.readline().strip())
        assert re.fullmatch(r"/dev/(?:pts/|ttys)\d+", port), "不是本次测试的伪终端"
        time.sleep(31)
        assert child.poll() is None, "伪串口在父进程仍存活时因空闲退出"
        with open(port, "r+b", buffering=0) as stream:
            data = b"\x00SCX\r\n\xff"
            assert stream.write(data) == len(data)
            received = bytearray()
            while len(received) < len(data):
                assert select.select([stream], [], [], 3)[0], "空闲后未收到回显"
                chunk = stream.read(4096)
                assert chunk, "回显中断"
                received.extend(chunk)
            assert received == data, "空闲后回显内容不一致"
        child.stdin.close()
        assert child.wait(timeout=3) == 0, "父进程关闭管道后未正常退出"
    finally:
        if child.poll() is None:
            child.kill()
print("独占伪串口空闲 31 秒、二进制回显和退出回收通过")
