"""Check the weekly installer job without running system installers or containers."""

import json
import os
import plistlib
import subprocess
import tempfile
import unittest
from contextlib import chdir
from pathlib import Path
from unittest.mock import patch

import installer_trial as trial
import linux_installer as linux
import macos_installer as mac
from artifacts import digest

HOSTED = {
    "GITHUB_ACTIONS": "true",
    "WEEKLY_RUNNER_ENVIRONMENT": "github-hosted",
    "RUNNER_OS": "Linux",
    "WEEKLY_INSTALL_TRIAL": "true",
    "GITHUB_SHA": "a" * 40,
}
TAG = "weekly-2026-12-28"
CPU = "x86_64"


class TrialTests(unittest.TestCase):
    """Tie the verified upload to the exact installer exercised in the job."""

    def test_monday_rollover(self):
        new = "weekly-2027-01-04"
        self.assertEqual(trial.previous_tag(new), TAG)
        self.assertEqual(trial.desktop_version(TAG), "26.12.28")
        with self.assertRaises(ValueError):
            trial.desktop_version("weekly-2026-12-29")

    def test_workstation_is_not_a_trial_host(self):
        trial.hosted_runner("linux", HOSTED)
        for key in set(HOSTED) - {"GITHUB_SHA"}:
            with self.subTest(key=key), self.assertRaises(ValueError):
                trial.hosted_runner("linux", {**HOSTED, key: ""})
        with self.assertRaises(ValueError):
            trial.hosted_runner("macos", HOSTED)

    @patch.dict(os.environ, HOSTED, clear=True)
    def test_receipt_pins_the_installed_package(self):
        with tempfile.TemporaryDirectory() as folder, chdir(folder):
            prior = trial.installer(
                trial.previous_tag(TAG), "linux", CPU, Path("target/previous")
            )
            current = trial.installer(TAG, "linux", CPU, Path("target/weekly"))
            for item in (prior, current):
                item.parent.mkdir(parents=True)
                item.write_bytes(item.name.encode())
            with patch.object(
                linux, "qualify", return_value={"installed": True}
            ) as probe:
                trial.qualify(TAG, "linux", CPU)
                probe.assert_called_once_with(prior.resolve(), current.resolve(), CPU)
            result = json.loads(
                Path("target/qualification/linux-x86_64.json").read_text()
            )
            self.assertEqual(result["commit"], HOSTED["GITHUB_SHA"])
            self.assertEqual(
                result["installer"], {"name": current.name, "sha256": digest(current)}
            )
            with (
                patch.object(
                    linux,
                    "qualify",
                    side_effect=lambda *_: current.write_bytes(b"changed"),
                ),
                self.assertRaisesRegex(ValueError, "changed"),
            ):
                trial.qualify(TAG, "linux", CPU)

    def test_linux_transfer_waits_for_transaction_status_and_cleans_up(self):
        for status in ("0", "1"):
            with (
                self.subTest(status=status),
                patch.object(linux, "run_output", side_effect=["trial", status]),
                patch.object(linux, "run") as run,
            ):
                args = (Path("old"), Path("new"), ("one", "two"), Path("out"))
                if status == "0":
                    linux.transaction(*args)
                    run.assert_any_call(
                        "docker", "cp", "trial:/upgraded", Path("out/Hyper")
                    )
                else:
                    with self.assertRaisesRegex(ValueError, "transaction failed"):
                        linux.transaction(*args)
                    self.assertNotIn("trial:/upgraded", str(run.call_args_list))
                run.assert_called_with("docker", "rm", "--force", "trial")

    def test_rpm_rejects_wrong_architecture_before_installing(self):
        with (
            patch.object(linux, "run_output", return_value="hyper aarch64 4.0"),
            self.assertRaisesRegex(ValueError, "RPM target"),
        ):
            linux.rpm_version(Path("previous.rpm"), CPU)

    def test_apple_checks_installed_version_and_architecture(self):
        with (
            tempfile.TemporaryDirectory() as folder,
            patch.object(mac, "APP", Path(folder)),
        ):
            info = mac.APP / "Contents/Info.plist"
            info.parent.mkdir()
            package = trial.installer(TAG, "macos", CPU, Path(folder))
            with (
                patch.object(mac, "run"),
                patch.object(mac, "architecture", return_value=CPU),
            ):
                for version in ["26.12.21", "26.12.28"]:
                    info.write_bytes(
                        plistlib.dumps(
                            {
                                "CFBundleShortVersionString": version,
                                "CFBundleIdentifier": mac.RECEIPT,
                            }
                        )
                    )
                    if version == "26.12.21":
                        with self.assertRaisesRegex(ValueError, "installed version"):
                            mac.install(package, CPU)
                    else:
                        self.assertEqual(mac.install(package, CPU), version)

    def test_unsigned_is_distinct_from_unverifiable(self):
        result = subprocess.CompletedProcess([], 1, "Status: no signature")
        with patch.object(mac.subprocess, "run", return_value=result):
            self.assertEqual(mac.signature(Path("test.pkg"))["state"], "unsigned")
            result.stdout = "bad package"
            with self.assertRaises(subprocess.CalledProcessError):
                mac.signature(Path("test.pkg"))
