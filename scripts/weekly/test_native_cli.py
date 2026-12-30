"""Check native CLI composition without executing package or installer commands."""

import os
import subprocess
import unittest
from pathlib import Path
from unittest.mock import patch

import native
import native_cli
from macos_installer import pkg_architectures
from test_policy import SHA, TAG


class NativeCliTests(unittest.TestCase):
    def test_cli_uses_the_runner_identity_and_only_reads_pkg_metadata_on_macos(
        self,
    ) -> None:
        root = Path("workspace")
        paths = native.NativePaths(
            root / "cache",
            root / "dist",
            root / "target/weekly",
            root / "node_modules/electron/dist",
        )
        for system, reader in (
            ("linux", None),
            ("windows", None),
            ("macos", pkg_architectures),
        ):
            with (
                self.subTest(system=system),
                patch.dict(os.environ, {"GITHUB_SHA": SHA}, clear=True),
                patch.object(native_cli.platform, "machine", return_value="arm64"),
                patch.object(Path, "cwd", return_value=root),
                patch.object(native, "stage") as stage,
            ):
                native_cli.main([TAG, system, "aarch64"])
                context = native.NativeContext(
                    system,
                    "aarch64",
                    native.Runner(SHA, "arm64"),
                    paths,
                    subprocess.run,
                )
                stage.assert_called_once_with(TAG, context, reader)

    def test_missing_arguments_or_sha_stop_before_staging(self) -> None:
        with (
            patch.dict(os.environ, {}, clear=True),
            patch.object(native, "stage") as stage,
        ):
            with self.assertRaisesRegex(SystemExit, "usage"):
                native_cli.main([TAG])
            with self.assertRaisesRegex(KeyError, "GITHUB_SHA"):
                native_cli.main([TAG, "linux", "x86_64"])
            stage.assert_not_called()
