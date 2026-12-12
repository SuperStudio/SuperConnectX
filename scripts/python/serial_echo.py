"""给打包版 Tauri 提供独占的伪串口。只回显测试数据，父进程关闭 stdin 后退出。"""

import os
import pty
import select
import sys
import tty

master, slave = pty.openpty()
try:
    tty.setraw(slave)
    os.set_blocking(master, False)
    print(os.ttyname(slave), flush=True)
    # WebKit 初始化和界面回归可能超过 30 秒。测试进程负责总超时，空闲不是退出信号。
    # 每次只缓存一块，回写受阻时也继续监听父进程的管道，避免残留后台进程。
    pending = b""
    while True:
        reads = [sys.stdin] if pending else [sys.stdin, master]
        ready, writable, _ = select.select(reads, [master] if pending else [], [])
        if sys.stdin in ready:
            break
        try:
            if master in writable:
                pending = pending[os.write(master, pending):]
            else:
                pending = os.read(master, 4096)
                if not pending:
                    break
        except BlockingIOError:
            continue
finally:
    os.close(slave)
    os.close(master)
