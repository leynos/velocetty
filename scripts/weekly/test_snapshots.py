"""Exercise packaged snapshot verification for each build target."""

import unittest
from pathlib import Path
from tempfile import TemporaryDirectory

from native import NativeContext, NativePaths, Runner, verify_snapshots


class Snapshots(unittest.TestCase):
    def test_rejects_missing_or_replaced_blobs_on_every_target(self):
        for system in ("linux", "macos", "windows"):
            for cpu in ("x86_64", "aarch64"):
                with (
                    self.subTest(system=system, cpu=cpu),
                    TemporaryDirectory() as root,
                ):
                    self.check_target(system, cpu, Path(root))

    def check_target(self, system, cpu, root: Path):
        binary = root / "payload/Hyper"
        arch = {"aarch64": "arm64", "x86_64": "x64"}[cpu]
        expected = root / "cache" / arch
        folder = binary.parent
        context_name = "v8_context_snapshot.bin"
        if system == "macos":
            binary = root / "payload/Hyper.app/Contents/MacOS/Hyper"
            folder = (
                binary.parents[1]
                / "Frameworks/Electron Framework.framework/Versions/A/Resources"
            )
            context_name = (
                "v8_context_snapshot." + ("arm64" if arch == "arm64" else cpu) + ".bin"
            )
        elif cpu == "aarch64":
            expected = root / "node_modules/electron/dist"
        folder.mkdir(parents=True)
        expected.mkdir(parents=True)
        for name in (context_name, "snapshot_blob.bin"):
            (expected / name).write_bytes(name.encode())
            (folder / name).write_bytes(name.encode())
        paths = NativePaths(
            root / "cache",
            root / "dist",
            root / "target/weekly",
            root / "node_modules/electron/dist",
        )
        native_context = NativeContext(
            system, cpu, Runner("a" * 40, cpu), paths, never_process
        )
        verify_snapshots(binary, native_context)
        (folder / context_name).write_bytes(b"other runtime")
        with self.assertRaisesRegex(ValueError, "snapshot"):
            verify_snapshots(binary, native_context)
        (folder / context_name).unlink()
        with self.assertRaisesRegex(ValueError, "snapshot"):
            verify_snapshots(binary, native_context)


def never_process(*args, **kwargs):
    raise AssertionError(f"Snapshot verification executed a process: {args}")
