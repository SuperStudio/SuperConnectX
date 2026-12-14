"""从本次验收的桌面程序和 cx 生成免安装包，回读并核对架构、权限和内容。"""

import io
import json
import os
import subprocess
import sys
import tarfile
import tempfile
import zipfile
from pathlib import Path

from check_cli_assets import validate
from cx_release import ARCH, ASSET, DIST, EXE, OS, VERSION, check_program, contents

MARKER = "superconnectx.portable"


def pack(path, target, app, cli):
    win = target == "win32-x64"
    ext = ".exe" if win else ""
    files = {"superconnectx" + ext: app, "cx" + ext: cli, MARKER: b"portable\n"}
    for data in (app, cli):
        validate(data, target)
    if win:
        with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as archive:
            for name, data in files.items():
                archive.writestr(name, data)
        with zipfile.ZipFile(path) as archive:
            assert archive.namelist() == list(files)
            for name, data in files.items():
                assert archive.read(name) == data
    else:
        with tarfile.open(path, "w:gz") as archive:
            for name, data in files.items():
                info = tarfile.TarInfo(name)
                info.size = len(data)
                info.mode = 0o644 if name == MARKER else 0o755
                archive.addfile(info, io.BytesIO(data))
        with tarfile.open(path) as archive:
            assert archive.getnames() == list(files)
            for item in archive:
                assert item.isfile() and (item.name == MARKER or item.mode == 0o755)
                assert archive.extractfile(item).read() == files[item.name]


def build(cwd, app):
    target = f"{OS}-{ARCH}"
    assert OS in ("win32", "linux")
    ext = "zip" if OS == "win32" else "tar.gz"
    output = cwd / "target/distribution" / f"SuperConnectX-v{VERSION}-{target}-portable.{ext}"
    with tempfile.TemporaryDirectory() as temp:
        cli = Path(temp) / EXE
        if OS == "win32":
            # 复用已随 NSIS 验收的独立程序，不从 PATH 查找。
            root = Path(os.environ.get("SCX_CLI_ASSET_DIR") or DIST)
            cli.write_bytes(contents(root / ASSET, OS))
        else:
            cli.write_bytes(app.with_name(EXE).read_bytes())
            cli.chmod(0o755)
        (cli.parent / MARKER).write_bytes(b"portable\n")
        check_program(cli)
        assert json.loads(subprocess.check_output([str(cli), "doctor", "--json"]))["managed"]
        pack(output, target, app.read_bytes(), cli.read_bytes())
    print("免安装包已校验", output)


if __name__ == "__main__":
    build(Path(sys.argv[1]), Path(sys.argv[2]))
