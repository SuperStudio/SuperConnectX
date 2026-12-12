"""给打包版 Tauri 提供独占的伪串口。只回显测试数据，父进程关闭 stdin 后退出。"""
import os
import pty
import select
import sys
import tty

master, slave = pty.openpty()
try:
    tty.setraw(slave)
    print(os.ttyname(slave), flush=True)
    while True:
        ready, _, _ = select.select([master, sys.stdin], [], [], 30)
        if not ready or sys.stdin in ready:
            break
        data = os.read(master, 4096)
        if not data:
            break
        while data:
            data = data[os.write(master, data):]
finally:
    os.close(slave)
    os.close(master)
