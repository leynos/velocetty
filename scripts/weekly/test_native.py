"""Exercise the weekly Linux staging contract without a runner or release API."""

import sys
import tarfile
import unittest
from contextlib import chdir, nullcontext
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

import native
from test_policy import SHA, TAG


class LinuxStaging(unittest.TestCase):
    def test_native_archive_uses_matching_electron_builder_tree(self):
        for arch, expected in (("x86_64", "x64"), ("aarch64", "arm64")):
            with (
                self.subTest(arch=arch),
                TemporaryDirectory() as root,
                chdir(root),
                patch.object(native, "smoke") as smoke,
            ):
                for folder, label in (
                    ("linux-unpacked", "x64"),
                    ("linux-arm64-unpacked", "arm64"),
                ):
                    tree = Path("dist", folder)
                    tree.mkdir(parents=True)
                    (tree / "hyper").write_text(label)
                Path(f"dist/Hyper-test-{expected}.rpm").write_text(expected)
                native.stage(TAG, "linux", arch, native.Runner(SHA, arch))
                base = Path("target/weekly") / f"Velocetty-{TAG}-linux-{arch}"
                archive = base.with_suffix(".tar.gz")
                with (
                    tarfile.open(archive) as payload,
                    payload.extractfile("./hyper") as binary,
                ):
                    self.assertEqual(binary.read(), expected.encode())
                smoke.assert_any_call(archive.resolve(), "linux", arch)
                smoke.assert_any_call(base.with_suffix(".rpm").resolve(), "linux", arch)

    def test_weekly_workflow_passes_arch_without_renaming_linux_stage(self):
        """Guard the former Arm64 stage rename specifically. Native staging is tested above."""
        root = Path(__file__).resolve().parents[2]
        workflow = (root / ".github/workflows/weekly.yml").read_text()
        self.assertNotIn("mv dist/linux-arm64-unpacked", workflow)
        self.assertIn('bun bin/package-linux.ts "$ARCH"', workflow)


def linux_payload(root: Path, wrapped: bool) -> Path:
    """Model either Linux layout, including the separate bin/hyper CLI."""
    entry = root / "hyper"
    helpers = root / "resources/bin"
    helpers.mkdir(parents=True)
    (helpers / "hyper").touch()
    elf = b"\x7fELF\x02\x01" + bytes(12) + (62).to_bytes(2, "little")
    for binary in (helpers / "bun", root / "pty.node", entry):
        binary.write_bytes(elf)
        binary.chmod(0o755)
    if wrapped:
        entry.rename(root / "hyper-electron")
        entry.write_text('#!/bin/sh\nexec ./hyper-electron "$@"\n')
        entry.chmod(0o755)
        (helpers / "hyper-launch").write_bytes(entry.read_bytes())
        for name in ("hyper-start.mjs", "hyper-ozone.mjs"):
            (helpers / name).write_text("export {};")
    return entry


@unittest.skipUnless(sys.platform == "linux", "Requires Linux executable permissions")
class LinuxSmoke(unittest.TestCase):
    @patch.object(native, "verify_snapshots")
    def test_checks_the_runtime_but_launches_the_public_entry(self, verify):
        for wrapped in (False, True):
            with (
                self.subTest(wrapped=wrapped),
                TemporaryDirectory() as folder,
                patch.object(
                    native, "extracted", return_value=nullcontext(Path(folder))
                ),
                patch.object(native, "run") as run,
            ):
                entry = linux_payload(Path(folder), wrapped)
                native.smoke(Path("test.rpm"), "linux", "x86_64")
                verify.assert_called_with(entry, "linux", "x86_64")
                run.assert_called_once_with(
                    "xvfb-run", "-a", "bun", "test/e2e/weekly-smoke.ts", entry
                )

    def test_rejects_broken_wrapped_payload_before_launch(self):
        for name, problem in (
            ("hyper", "permissions"),
            ("hyper", "content"),
            ("hyper-electron", "permissions"),
            ("hyper-electron", "architecture"),
            ("resources/bin/hyper-launch", "missing"),
            ("resources/bin/hyper-start.mjs", "missing"),
            ("resources/bin/hyper-ozone.mjs", "missing"),
        ):
            with (
                self.subTest(name=name, problem=problem),
                TemporaryDirectory() as folder,
                patch.object(
                    native, "extracted", return_value=nullcontext(Path(folder))
                ),
                patch.object(native, "run") as run,
            ):
                root = Path(folder)
                linux_payload(root, True)
                target = root / name
                if problem == "permissions":
                    target.chmod(0o644)
                elif problem == "architecture":
                    target.write_bytes(
                        target.read_bytes()[:18] + (183).to_bytes(2, "little")
                    )
                elif problem == "missing":
                    target.unlink()
                else:
                    target.write_text("#!/bin/sh\nexit 0\n")
                reason = {
                    "permissions": "inaccessible Linux file",
                    "missing": "inaccessible Linux file",
                    "architecture": "Wrong architecture.*hyper-electron",
                    "content": "Unexpected Linux launcher",
                }[problem]
                with self.assertRaisesRegex(ValueError, reason):
                    native.smoke(Path("test.rpm"), "linux", "x86_64")
                run.assert_not_called()


class BinaryHeaders(unittest.TestCase):
    def test_native_machine_fields(self):
        with TemporaryDirectory() as folder:
            path = Path(folder, "helper")
            for system, prefix, codes in (
                ("linux", b"\x7fELF\x02\x01" + bytes(12), (62, 183)),
                ("macos", b"\xcf\xfa\xed\xfe", (0x1000007, 0x100000C)),
                ("windows", b"MZ" + bytes(58) + b"\x40\0\0\0PE\0\0", (0x8664, 0xAA64)),
            ):
                for code, arch in zip(codes, ("x86_64", "aarch64"), strict=True):
                    path.write_bytes(prefix + code.to_bytes(4, "little"))
                    self.assertEqual(native.architecture(path, system), arch)
                for invalid in (b"garbage", prefix, prefix + bytes(4)):
                    path.write_bytes(invalid)
                    with self.assertRaises(ValueError):
                        native.architecture(path, system)
            path.write_bytes(b"MZ" + bytes(58) + b"\x40\0\0\0XX\0\0\x64\x86")
            with self.assertRaisesRegex(ValueError, "Missing PE header"):
                native.architecture(path, "windows")

    @unittest.skipUnless(
        sys.platform == "linux", "Requires Linux executable permissions"
    )
    def test_wrong_helper_or_pty_prevents_smoke(self):
        for component in ("pty.node", "resources/bin/bun"):
            with (
                TemporaryDirectory() as folder,
                patch.object(
                    native, "extracted", return_value=nullcontext(Path(folder))
                ),
                patch.object(native, "run") as run,
            ):
                root = Path(folder)
                linux_payload(root, False)
                binary = root / component
                binary.write_bytes(
                    binary.read_bytes()[:18] + (183).to_bytes(2, "little")
                )
                with self.assertRaisesRegex(ValueError, "Wrong architecture"):
                    native.smoke(Path("test.rpm"), "linux", "x86_64")
                run.assert_not_called()
