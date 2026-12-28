"""Exercise the weekly Linux staging contract without a runner or release API."""

import os
import tarfile
import unittest
from contextlib import chdir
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
