"""Exercise packaged snapshot verification for each build target."""

import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from typing import Never

from native import NativeContext, NativePaths, Runner, verify_snapshots


class Snapshots(unittest.TestCase):
    def test_rejects_missing_or_replaced_blobs_on_every_target(self) -> None:
        for system in ("linux", "macos", "windows"):
            for cpu in ("x86_64", "aarch64"):
                with (
                    self.subTest(system=system, cpu=cpu),
                    TemporaryDirectory() as root,
                ):
                    self.check_target(system, cpu, Path(root))

    def check_target(self, system: str, cpu: str, root: Path) -> None:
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
        for name in (context_name, "snapshot_blob.bin"):
            with self.subTest(blob=name):
                self.check_invalid_blob(
                    binary, native_context, expected / name, folder / name
                )

    def check_invalid_blob(
        self, binary: Path, context: NativeContext, source: Path, installed: Path
    ) -> None:
        original = source.read_bytes()
        installed.write_bytes(bytes([original[0] ^ 1]) + original[1:])
        with self.assertRaisesRegex(ValueError, "snapshot"):
            verify_snapshots(binary, context)
        installed.unlink()
        with self.assertRaisesRegex(ValueError, "snapshot"):
            verify_snapshots(binary, context)
        for path in (source, installed):
            path.write_bytes(b"")
        with self.assertRaisesRegex(ValueError, "snapshot"):
            verify_snapshots(binary, context)
        for path in (source, installed):
            path.write_bytes(original)


def never_process(*args: object, **kwargs: object) -> Never:
    raise AssertionError(f"Snapshot verification executed a process: {args}")
