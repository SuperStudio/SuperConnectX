"""发布任务只解析归档和二进制头，不执行其他平台的程序。"""

import sys
from pathlib import Path

from cx_release import TRIPLES, VERSION, contents

if not __debug__:
    raise RuntimeError("发布验收禁止关闭断言")


def validate(data, target):
    if target.startswith("darwin"):
        cpu = 0x0100000C if target.endswith("arm64") else 0x01000007
        ok = (
            data[:4] == bytes.fromhex("cffaedfe")
            and int.from_bytes(data[4:8], "little") == cpu
        )
    elif target == "linux-x64":
        ok = data[:6] == b"\x7fELF\x02\x01" and data[18:20] == b"\x3e\0"
    elif target == "win32-x64":
        base = int.from_bytes(data[60:64], "little")
        ok = data[:2] == b"MZ" and data[base : base + 6] == b"PE\0\0\x64\x86"
    else:
        ok = False
    if not ok:
        raise ValueError("附件平台或架构错误 " + target)


def inspect(root):
    expected = {}
    for target in TRIPLES:
        ext = "zip" if target.startswith("win32") else "tar.gz"
        name = f"SuperConnectX-v{VERSION}-{target}-cli.{ext}"
        expected[name] = target
    if sorted(p.name for p in root.iterdir()) != sorted(expected):
        raise ValueError("CLI 版本、文件名或平台数量不符")
    for name, target in expected.items():
        validate(contents(root / name, target.split("-")[0]), target)


if __name__ == "__main__":
    inspect(Path(sys.argv[1]))
