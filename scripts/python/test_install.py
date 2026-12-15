"""在一次性 GitHub 托管运行器验收安装、重复安装和卸载。Mac 只使用临时目录。"""

import json
import os
import shutil
import subprocess
import tempfile
import time
from pathlib import Path

from cx_release import ARCH, OS, ROOT, VERSION

DIST = ROOT / "native/desktop/target/distribution"
PREFIX = f"SuperConnectX-v{VERSION}-{OS}-{ARCH}"


def run(*args):
    return subprocess.run(args, check=True, timeout=120, stdout=subprocess.PIPE).stdout


def check(binary, root):
    assert json.loads(run(binary, "--version", "--json"))["version"] == VERSION
    data = json.loads(run(binary, "--config-dir", root / "config", "doctor", "--json"))
    assert data["managed"] is True
    assert (
        run(
            binary, "--config-dir", root / "config", "send", "1", "AT", "--dry-run"
        ).strip()
        == b"41 54 0D 0A"
    )


def mac(root):
    app = root / "SuperConnectX.app"
    for archive in (".zip", ".app.tar.gz"):
        package = DIST / (PREFIX + archive)
        if archive == ".zip":
            run("ditto", "-x", "-k", package, root)
        else:
            # 升级包解到独立目录，确认只有一个 .app 后整体替换临时旧副本。
            update = root / "update"
            update.mkdir()
            run("tar", "-xzf", package, "-C", update)
            assert list(update.iterdir()) == [update / app.name]
            app.rename(root / "previous.app")
            (update / app.name).rename(app)
        assert os.access(app / "Contents/MacOS/superconnectx", os.X_OK)
        check(app / "Contents/MacOS/cx", root)
    link = root / "cx"
    link.symlink_to(app / "Contents/MacOS/cx")
    check(link, root)
    app.rename(root / "removed.app")
    assert not link.exists()


def windows(root):
    import winreg

    def paths():
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, "Environment") as key:
            try:
                raw = winreg.QueryValueEx(key, "Path")[0]
            except FileNotFoundError:
                return []
            return [os.path.normcase(p) for p in raw.split(";") if p]

    folder = root / "SuperConnectX"
    original = paths()
    target = os.path.normcase(folder)
    assert target not in original
    binary = folder / "cx.exe"
    for _ in range(2):
        run(DIST / (PREFIX + ".exe"), "/S", f"/D={folder}")
        assert (folder / "superconnectx.exe").is_file()
        assert paths().count(target) == 1
        check(binary, root)
    run(folder / "uninstall.exe", "/S")
    # NSIS 会先把卸载器复制到临时目录，再由子进程清理安装目录。
    deadline = time.monotonic() + 30
    while time.monotonic() < deadline and (binary.exists() or target in paths()):
        time.sleep(0.2)
    assert (
        paths() == original
        and not binary.exists()
        and not (folder / "superconnectx.exe").exists()
    )


def linux(root):
    archive = DIST / (PREFIX + ".deb")
    package = run("dpkg-deb", "-f", archive, "Package").decode().strip()
    assert package == "superconnectx", (
        f"deb 包名应沿用 1.x 的 superconnectx，实际为 {package!r}"
    )
    assert run("dpkg-deb", "-f", archive, "Architecture").strip() == b"amd64"
    rule = Path("/etc/udev/rules.d/70-superconnectx-serial.rules")
    assert not rule.exists(), "系统已有同名串口规则，不能覆盖"
    binary = Path("/usr/bin/cx")
    assert not binary.exists() and not shutil.which("superconnectx")
    for _ in range(2):
        run("sudo", "-n", "dpkg", "-i", archive)
        assert (
            run("dpkg-query", "-W", "-f=${Status}", package) == b"install ok installed"
        )
        assert os.access("/usr/bin/superconnectx", os.X_OK)
        assert rule.read_text().splitlines() == [
            f'SUBSYSTEM=="tty", KERNEL=="{name}[0-9]*", TAG+="uaccess"'
            for name in ("ttyUSB", "ttyACM", "ttyAMA", "rfcomm", "ttyS")
        ]
        check(binary, root)
    run("sudo", "-n", "dpkg", "-r", package)
    assert not binary.exists() and not Path("/usr/bin/superconnectx").exists()
    assert not rule.exists(), "卸载后遗留串口授权规则"


if __name__ == "__main__":
    if OS != "darwin" and (
        os.environ.get("RUNNER_ENVIRONMENT") != "github-hosted"
        or os.environ.get("GITHUB_ACTIONS") != "true"
    ):
        raise RuntimeError("仅在 GitHub 托管运行器执行系统安装测试")
    with tempfile.TemporaryDirectory(prefix="scx-install-") as tmp:
        {"darwin": mac, "win32": windows, "linux": linux}[OS](Path(tmp))
    print(PREFIX, "安装、覆盖与移除验收通过")
