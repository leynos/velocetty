"""Verify native qualification receives ports and persists only at the CLI edge."""

import json
import os
import subprocess
import tempfile
import unittest
from datetime import date, timedelta
from pathlib import Path
from typing import Never
from unittest.mock import patch

import linux_installer as linux
import trial_cli
from artifacts import digest
from installer_trial import (
    TrialAdapters,
    TrialContext,
    TrialHost,
    TrialPaths,
    TrialRuntime,
    TrialTarget,
    qualify,
)
from native import NativeContext, NativePaths, Runner
from policy import desktop_version, names, previous_tag
from runner_facts import hosted_runner_policy, runner_facts
from trial_cli import main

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


class TrialPolicyTests(unittest.TestCase):
    """Tie weekly version and runner policy to the installer boundary."""

    def test_monday_rollover(self) -> None:
        new = "weekly-2027-01-04"
        self.assertEqual(previous_tag(new), TAG)
        self.assertEqual(desktop_version(TAG), "26.12.28")
        with self.assertRaises(ValueError):
            desktop_version("weekly-2026-12-29")

    def test_every_supported_monday_has_a_distinct_desktop_version(self) -> None:
        first = date(2000, 1, 3)
        last = date(2099, 12, 28)
        week = timedelta(weeks=1)
        versions = set()
        monday = first
        while monday <= last:
            version = desktop_version(f"weekly-{monday}")
            self.assertNotIn(version, versions, monday)
            versions.add(version)
            year, month, day = map(int, version.split("."))
            self.assertEqual(date(2000 + year, month, day), monday)
            monday += week
        self.assertEqual(len(versions), 5218)
        for outside in (first - timedelta(weeks=1), last + timedelta(weeks=1)):
            with (
                self.subTest(outside=outside),
                self.assertRaisesRegex(
                    ValueError, "Outside the weekly installer version range"
                ),
            ):
                desktop_version(f"weekly-{outside}")

    def test_workstation_is_not_a_trial_host(self) -> None:
        hosted_runner_policy("linux", runner_facts(HOSTED, "Linux", 1000))
        for key in (
            "CI",
            "GITHUB_RUN_ID",
            "GITHUB_WORKSPACE",
            "RUNNER_TEMP",
            "GITHUB_ACTIONS",
            "WEEKLY_RUNNER_ENVIRONMENT",
            "RUNNER_OS",
            "WEEKLY_INSTALL_TRIAL",
        ):
            with self.subTest(key=key), self.assertRaises(ValueError):
                hosted_runner_policy(
                    "linux", runner_facts({**HOSTED, key: ""}, "Linux", 1000)
                )
        for uid in (0, None):
            with (
                self.subTest(uid=uid),
                self.assertRaisesRegex(ValueError, "ordinary user"),
            ):
                hosted_runner_policy("linux", runner_facts(HOSTED, "Linux", uid))
        with self.assertRaises(ValueError):
            hosted_runner_policy("macos", runner_facts(HOSTED, "Linux", 501))


def rpm_name(tag: str) -> str:
    """Select the RPM fixture, for example the previous week's x86_64 build."""
    return next(name for name in names(tag, "linux", "x86_64") if name.endswith(".rpm"))


class InstallerBoundaryTests(unittest.TestCase):
    def test_cli_composes_trials_with_explicit_install_roots_and_lstat(self) -> None:
        target = TrialTarget(TAG, "linux", "x86_64")
        host = TrialHost(HOSTED, "Linux", 1000)
        runtime = TrialRuntime(Runner(HOSTED["GITHUB_SHA"], "x86_64"), subprocess.run)
        with (
            patch.object(trial_cli, "_cli_host", return_value=host),
            patch.object(trial_cli, "_cli_runtime", return_value=runtime),
            patch.object(
                trial_cli, "platform_trials", return_value={"linux": lambda *_: {}}
            ) as compose,
        ):
            context = trial_cli._cli_context(target)

        self.assertEqual(context.target, target)
        options = compose.call_args.kwargs
        self.assertEqual(options["linux_install_root"], Path("/opt/Hyper"))
        self.assertEqual(options["macos_install_root"], Path("/Applications/Hyper.app"))
        self.assertIs(options["stat_path"], os.lstat)

    def test_platform_trial_uses_injected_linux_root_and_lstat(self) -> None:
        target = TrialTarget(TAG, "linux", "x86_64")
        host = TrialHost(HOSTED, "Linux", 1000)
        runtime = TrialRuntime(Runner(HOSTED["GITHUB_SHA"], "x86_64"), subprocess.run)
        context = trial_cli.PlatformTrialContext(target, host, runtime, Path.cwd())
        observed = []

        def capture(_previous: Path, _current: Path, _arch: str, ports: object) -> dict:
            observed.append(ports)
            return {}

        install_root = Path("/test/opt/Hyper")
        with patch.object(linux, "qualify", side_effect=capture):
            adapter = trial_cli.platform_trials(
                context, install_root, Path("/test/Applications/Hyper.app"), os.lstat
            )["linux"]
            adapter(Path("old.rpm"), Path("current.rpm"), "x86_64")

        self.assertEqual(len(observed), 1)
        self.assertEqual(observed[0].paths.install_root, install_root)
        self.assertIs(observed[0].sandbox_stat, os.lstat)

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

            def process(command: list[str | Path], **options: object) -> Never:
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
