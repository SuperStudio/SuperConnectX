"""离线构造四种归档，验证发布任务能拒绝少包、错平台和多余文件。"""

import tarfile
import tempfile
import unittest
import zipfile
from io import BytesIO
from pathlib import Path

from check_cli_assets import inspect, validate
from cx_release import TRIPLES, VERSION, contents


class CliAssets(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        # 仅模拟二进制头，不生成可执行程序，也不加载任何外部代码。
        self.headers = {
            "darwin-arm64": bytes.fromhex("cffaedfe0c000001"),
            "darwin-x64": bytes.fromhex("cffaedfe07000001"),
            "linux-x64": b"\x7fELF\x02\x01" + bytes(12) + b"\x3e\0",
            "win32-x64": b"MZ"
            + bytes(58)
            + (64).to_bytes(4, "little")
            + b"PE\0\0\x64\x86",
        }
        self.assertEqual(set(self.headers), set(TRIPLES))

    def package(self, target, names=None, mode=0o755):
        data = self.headers[target]
        win = target.startswith("win32")
        ext = "zip" if win else "tar.gz"
        path = self.root / f"SuperConnectX-v{VERSION}-{target}-cli.{ext}"
        if win:
            with zipfile.ZipFile(path, "w") as archive:
                for name in names or ["cx.exe"]:
                    archive.writestr(name, data)
        else:
            with tarfile.open(path, "w:gz") as archive:
                for name in names or ["cx"]:
                    entry = tarfile.TarInfo(name)
                    entry.mode = mode
                    entry.size = len(data)
                    archive.addfile(entry, BytesIO(data))
        return path

    def test_exact_set_and_names(self):
        for target in self.headers:
            with self.assertRaises(ValueError):
                inspect(self.root)
            self.package(target)
        inspect(self.root)
        (self.root / "old.zip").write_bytes(b"extra")
        with self.assertRaises(ValueError):
            inspect(self.root)

    def test_mismatched_architecture(self):
        for source, data in self.headers.items():
            validate(data, source)
            for target in self.headers:
                if source != target:
                    with self.assertRaises(ValueError):
                        validate(data, target)

    def test_single_file_only(self):
        for target in self.headers:
            os_name = target.split("-")[0]
            name = "cx.exe" if os_name == "win32" else "cx"
            for names in (["../" + name], [name, "helper"]):
                with self.assertRaises(AssertionError):
                    contents(self.package(target, names), os_name)
            if os_name != "win32":
                with self.assertRaises(AssertionError):
                    contents(self.package(target, mode=0o644), os_name)


if __name__ == "__main__":
    unittest.main()
