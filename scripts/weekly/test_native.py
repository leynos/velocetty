"""Exercise the weekly Linux staging contract without a runner or release API."""

import os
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
                patch.object(native.platform, "machine", return_value=arch),
                patch.dict(os.environ, GITHUB_SHA=SHA),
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
                native.stage(TAG, "linux", arch)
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
    def test_checks_the_runtime_but_launches_the_public_entry(self):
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
