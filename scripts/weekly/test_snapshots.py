"""Exercise packaged snapshot verification for each build target."""

import unittest
from contextlib import chdir
from pathlib import Path
from tempfile import TemporaryDirectory

from native import verify_snapshots


class Snapshots(unittest.TestCase):
    def test_rejects_missing_or_replaced_blobs_on_every_target(self):
        for system in ("linux", "macos", "windows"):
            for cpu in ("x86_64", "aarch64"):
                with (
                    self.subTest(system=system, cpu=cpu),
                    TemporaryDirectory() as root,
                    chdir(root),
                ):
                    self.check_target(system, cpu)

    def check_target(self, system, cpu):
        binary = Path("payload/Hyper")
        arch = {"aarch64": "arm64", "x86_64": "x64"}[cpu]
        expected = Path("cache", arch)
        folder = binary.parent
        context = "v8_context_snapshot.bin"
        if system == "macos":
            binary = Path("payload/Hyper.app/Contents/MacOS/Hyper")
            folder = (
                binary.parents[1]
                / "Frameworks/Electron Framework.framework/Versions/A/Resources"
            )
            context = (
                "v8_context_snapshot." + ("arm64" if arch == "arm64" else cpu) + ".bin"
            )
        elif cpu == "aarch64":
            expected = Path("node_modules/electron/dist")
        folder.mkdir(parents=True)
        expected.mkdir(parents=True)
        for name in (context, "snapshot_blob.bin"):
            (expected / name).write_bytes(name.encode())
            (folder / name).write_bytes(name.encode())
        verify_snapshots(binary, system, cpu)
        (folder / context).write_bytes(b"other runtime")
        with self.assertRaisesRegex(ValueError, "snapshot"):
            verify_snapshots(binary, system, cpu)
        (folder / context).unlink()
        with self.assertRaisesRegex(ValueError, "snapshot"):
            verify_snapshots(binary, system, cpu)
