"""Verify native qualification receives ports and persists only at the CLI edge."""

import json
import subprocess
import tempfile
import unittest
from pathlib import Path

from artifacts import digest
from installer_trial import (
    TrialAdapters,
    TrialContext,
    TrialHost,
    TrialPaths,
    TrialRuntime,
    TrialTarget,
    main,
    previous_tag,
    qualify,
)
from native import NativeContext, NativePaths, Runner
from policy import names

TAG = "weekly-2026-12-28"
HOSTED = {
    "GITHUB_ACTIONS": "true",
    "CI": "true",
    "WEEKLY_RUNNER_ENVIRONMENT": "github-hosted",
    "RUNNER_OS": "Linux",
    "WEEKLY_INSTALL_TRIAL": "true",
    "GITHUB_RUN_ID": "1234",
    "GITHUB_WORKSPACE": "/runner/work/velocetty",
    "RUNNER_TEMP": "/runner/temp",
    "GITHUB_SHA": "a" * 40,
}


def rpm_name(tag: str) -> str:
    """Select the RPM fixture, for example the previous week's x86_64 build."""
    return next(name for name in names(tag, "linux", "x86_64") if name.endswith(".rpm"))


class InstallerBoundaryTests(unittest.TestCase):
    def test_windows_arm64_uses_portable_zip_smoke_without_installer_claims(
        self,
    ) -> None:
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            previous = (
                root / "target/previous/Velocetty-weekly-2026-12-21-windows-aarch64.zip"
            )
            current = (
                root / "target/weekly/Velocetty-weekly-2026-12-28-windows-aarch64.zip"
            )
            previous.parent.mkdir(parents=True)
            current.parent.mkdir(parents=True)
            previous.write_bytes(b"previous portable package")
            current.write_bytes(b"current portable package")
            windows_host = {**HOSTED, "RUNNER_OS": "Windows"}
            smoke_calls = []

            def process(
                command: list[str | Path], **options: object
            ) -> subprocess.CompletedProcess[str]:
                raise AssertionError(
                    f"Portable smoke should not run process command {command}"
                )

            def smoke(package: Path, context: NativeContext) -> None:
                smoke_calls.append((package, context))

            paths = TrialPaths(
                previous.parent,
                current.parent,
                root / "target/qualification",
                NativePaths(
                    root / "cache", root / "dist", current.parent, root / "electron"
                ),
            )
            host = TrialHost(windows_host, "Windows", None)
            runtime = TrialRuntime(Runner(HOSTED["GITHUB_SHA"], "ARM64"), process)
            adapters = TrialAdapters({}, smoke)
            evidence = qualify(
                TrialContext(
                    TrialTarget(TAG, "windows", "aarch64"),
                    host,
                    runtime,
                    paths,
                    adapters,
                )
            )

            self.assertEqual(
                [call[0].name for call in smoke_calls], [previous.name, current.name]
            )
            self.assertTrue(
                all(call[1].identity == runtime.identity for call in smoke_calls)
            )
            self.assertTrue(
                all(call[1].process is runtime.process for call in smoke_calls)
            )
            self.assertEqual(evidence["delivery"], "portable")
            self.assertTrue(
                evidence["extracted"]
                and evidence["cleaned_up"]
                and evidence["launch_succeeded"]
                and evidence["pty_smoke"]
            )
            self.assertEqual(
                evidence["package"], {"name": current.name, "sha256": digest(current)}
            )
            self.assertFalse(
                {"installed", "removed", "upgraded_from", "upgrade_succeeded"}
                & evidence.keys()
            )
            self.assertFalse(paths.qualification.exists())

    def test_cli_injects_dependencies_and_persists_qualification_receipt(self) -> None:
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            old_folder = root / "target/previous"
            current_folder = root / "target/weekly"
            old_folder.mkdir(parents=True)
            current_folder.mkdir(parents=True)
            old_name = rpm_name(previous_tag(TAG))
            current_name = rpm_name(TAG)
            old_package, current_package = (
                old_folder / old_name,
                current_folder / current_name,
            )
            old_package.write_bytes(b"previous rpm")
            current_package.write_bytes(b"current rpm")
            calls = []

            def process(
                command: list[str | Path], **options: object
            ) -> subprocess.CompletedProcess[str]:
                calls.append((command, options))
                return subprocess.CompletedProcess(command, 0, stdout="", stderr="")

            def qualify(previous: Path, current: Path, arch: str) -> dict[str, object]:
                self.assertEqual(previous, old_package.resolve())
                self.assertEqual(current, current_package.resolve())
                self.assertEqual(arch, "x86_64")
                return {
                    "upgraded_from": "26.12.21",
                    "upgraded_to": "26.12.28",
                    "installed": True,
                    "removed": True,
                    "upgrade_succeeded": True,
                    "pty_smoke": True,
                    "signature": {"state": "unsigned", "disclosure": "Test fixture"},
                }

            main(
                [TAG, "linux", "x86_64"],
                TrialContext(
                    TrialTarget(TAG, "linux", "x86_64"),
                    TrialHost(HOSTED, "Linux", 1000),
                    TrialRuntime(Runner(HOSTED["GITHUB_SHA"], "x86_64"), process),
                    TrialPaths(
                        old_folder,
                        current_folder,
                        root / "target/qualification",
                        NativePaths(
                            root / "cache",
                            root / "dist",
                            current_folder,
                            root / "node_modules/electron/dist",
                        ),
                    ),
                    TrialAdapters({"linux": qualify}, lambda _package, _context: None),
                ),
            )

            receipt = root / "target/qualification/linux-x86_64.json"
            evidence = json.loads(receipt.read_text(encoding="utf-8"))
            self.assertEqual(evidence["commit"], HOSTED["GITHUB_SHA"])
            self.assertEqual(evidence["previous_tag"], previous_tag(TAG))
            self.assertEqual(
                evidence["installer"],
                {"name": current_name, "sha256": digest(current_package)},
            )
            self.assertEqual(evidence["delivery"], "installer")
            self.assertEqual(calls, [])


if __name__ == "__main__":
    unittest.main()
