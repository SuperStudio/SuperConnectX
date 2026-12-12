"""独立的 Rust 构建和发布验收。只依赖 Python 标准库，不运行 Node 或 npm。"""

import hashlib
import io
import json
import os
import platform
import re
import subprocess
import sys
import tarfile
import tempfile
import zipfile
from pathlib import Path

from test_cx import smoke

if not __debug__:
    raise RuntimeError("发布验收禁止关闭断言")


ROOT = Path(__file__).resolve().parents[2]
WORK = ROOT / "native/cx"
MANIFEST = WORK / "Cargo.toml"
DIST = WORK / "target/distribution"
VERSION = json.loads((ROOT / "package.json").read_text(encoding="utf8"))["version"]
OS = {"Darwin": "darwin", "Linux": "linux", "Windows": "win32"}[platform.system()]
ARCH = {"aarch64": "arm64", "arm64": "arm64", "x86_64": "x64", "amd64": "x64"}[
    platform.machine().lower()
]
EXE = "cx.exe" if OS == "win32" else "cx"
ASSET = f"SuperConnectX-v{VERSION}-{OS}-{ARCH}-cli." + (
    "zip" if OS == "win32" else "tar.gz"
)
TRIPLES = {
    "win32-x64": "x86_64-pc-windows-msvc",
    "darwin-arm64": "aarch64-apple-darwin",
    "darwin-x64": "x86_64-apple-darwin",
    "linux-x64": "x86_64-unknown-linux-gnu",
}
TARGET = TRIPLES[f"{OS}-{ARCH}"]


def environment():
    env = os.environ.copy()
    # 与桌面配置和 Rust build.rs 同步。仅显式配置或实际 CI 仓库可覆盖上游。
    repo = (
        env.get("SCX_UPDATE_REPO")
        or env.get("GITHUB_REPOSITORY")
        or "SuperStudio/SuperConnectX"
    )
    assert re.fullmatch(r"[\w-]+/[\w-][\w.-]*", repo)
    env["SCX_UPDATE_REPO"] = repo
    public = (
        Path.home() / ".config/superconnectx-release" / repo.lower() / "updater.key.pub"
    )
    if not env.get("CI") and not env.get("SCX_UPDATER_PUBLIC_KEY") and public.is_file():
        env["SCX_UPDATER_PUBLIC_KEY"] = public.read_text().strip()
    return env


def cargo(action, *options, output=False):
    result = subprocess.run(
        ["cargo", action, "--manifest-path", str(MANIFEST), "--locked", *options],
        cwd=ROOT,
        env=environment(),
        check=True,
        text=True,
        stdout=subprocess.PIPE if output else None,
    )
    return result.stdout


def check_program(path, full=False):
    details = (
        smoke(path, VERSION)
        if full
        else json.loads(subprocess.check_output([str(path), "-v", "--json"]))
    )
    assert details["version"] == VERSION and details["target"] == TARGET, details
    env = environment()
    assert details["repository"] == env["SCX_UPDATE_REPO"]
    if env.get("GITHUB_SHA"):
        assert details["commit"] == env["GITHUB_SHA"][:12], "CLI 来源提交不匹配"
    status = json.loads(subprocess.check_output([str(path), "doctor", "--json"]))
    assert status["signedUpdates"] == bool(
        env.get("SCX_UPDATER_PUBLIC_KEY", "").strip()
    ), "CLI 升级配置不一致"
    print(
        "cx",
        TARGET,
        VERSION,
        path.stat().st_size,
        hashlib.sha256(path.read_bytes()).hexdigest(),
    )


def build():
    cargo("build", "--release", "--bin", "cx", "-j", "3")
    program = WORK / "target/release" / EXE
    check_program(program, True)
    DIST.mkdir(parents=True, exist_ok=True)
    temp = DIST / ("." + ASSET + ".tmp")
    if OS == "win32":
        with zipfile.ZipFile(temp, "w", compression=zipfile.ZIP_DEFLATED) as archive:
            archive.write(program, EXE)
    else:
        with tarfile.open(temp, "w:gz", format=tarfile.USTAR_FORMAT) as archive:
            entry = tarfile.TarInfo(EXE)
            entry.mode = 0o755
            entry.size = program.stat().st_size
            archive.addfile(entry, io.BytesIO(program.read_bytes()))
    assert contents(temp, OS) == program.read_bytes()
    temp.replace(DIST / ASSET)
    return DIST / ASSET


def contents(path, system):
    # 发布前不执行其他架构的附件。限制成员类型、数量及大小，另由发布脚本检查架构。
    limit = 64 * 1024 * 1024
    assert path.is_file() and not path.is_symlink() and 0 < path.stat().st_size <= limit
    if system == "win32":
        with zipfile.ZipFile(path) as archive:
            assert archive.namelist() == ["cx.exe"]
            member = archive.infolist()[0]
            assert 0 < member.file_size <= limit and (member.external_attr >> 28) in (
                0,
                8,
            )
            data = archive.read(member)
    else:
        with tarfile.open(path, "r:gz") as archive:
            entry = archive.next()
            assert (
                entry
                and entry.name == "cx"
                and entry.isfile()
                and entry.mode & 0o111
                and 0 < entry.size <= limit
            )
            data = archive.extractfile(entry).read()
            assert not archive.next()
    return data


def verify():
    subprocess.run(
        [sys.executable, "-B", str(ROOT / "scripts/python/test_cli_assets.py")],
        check=True,
    )
    subprocess.run(
        ["cargo", "fmt", "--manifest-path", str(MANIFEST), "--all", "--check"],
        check=True,
    )
    tree = cargo(
        "tree",
        "--workspace",
        "--edges",
        "normal,build",
        "--prefix",
        "none",
        output=True,
    )
    forbidden = re.findall(
        r"^(?:tauri|wry|webkit2gtk|napi|electron|gtk)(?:[-_ ].*)?$", tree, re.MULTILINE
    )
    assert not forbidden, forbidden
    cargo("test", "--workspace")
    cargo("clippy", "--workspace", "--all-targets", "--", "-D", "warnings")
    archive = build()
    from check_cli_assets import validate

    validate(contents(archive, OS), f"{OS}-{ARCH}")
    if OS == "linux":
        program = WORK / "target/release/cx"
        linked = subprocess.check_output(["ldd", str(program)], text=True)
        assert not re.search(r"webkit|gtk|not found", linked, re.IGNORECASE), linked
        print(linked)
        versions = re.findall(
            r"GLIBC_(\d+)\.(\d+)",
            subprocess.check_output(["objdump", "-T", str(program)], text=True),
        )
        if versions:
            print(
                "最低 glibc",
                ".".join(map(str, max(tuple(map(int, v)) for v in versions))),
            )


def prepare(bundle):
    # CI 复用同一提交的已验证附件。不存在时失败，禁止静默重建另一个 cx。
    incoming = os.environ.get("SCX_CLI_ASSET_DIR")
    archive = Path(incoming).resolve() / ASSET if incoming else build()
    data = contents(archive, OS)
    sidecar = (
        bundle / "target/sidecar" / ("cx-" + TARGET + (".exe" if OS == "win32" else ""))
    )
    sidecar.parent.mkdir(exist_ok=True, parents=True)
    sidecar.write_bytes(data)
    sidecar.chmod(0o755)
    check_program(sidecar)


def bundled(path):
    with tempfile.TemporaryDirectory(prefix="scx-cli-unpack-") as tmp:
        if OS == "win32":
            subprocess.run(
                ["7z", "e", "-y", str(path), "cx.exe", "-r", "-o" + tmp], check=True
            )
            source = Path(tmp) / "cx.exe"
        else:
            source = path
        assert source.is_file(), "完整包缺失 cx"
        root = Path(os.environ.get("SCX_CLI_ASSET_DIR") or DIST)
        assert source.read_bytes() == contents(root / ASSET, OS), (
            "完整包与独立包中的 cx 不一致"
        )
        check_program(source, True)


if __name__ == "__main__":
    action = sys.argv[1]
    if action == "verify":
        verify()
    elif action == "build":
        build()
    elif action == "prepare":
        prepare(Path(sys.argv[2]).resolve())
    elif action == "bundled":
        bundled(Path(sys.argv[2]).resolve())
    else:
        raise SystemExit(
            "用法 cx_release.py verify | build | prepare DIR | bundled FILE"
        )
