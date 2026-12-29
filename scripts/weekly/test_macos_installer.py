"""Exercise macOS installer qualification with injected process ports."""

import plistlib
import subprocess
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

import macos_installer as mac

HOSTED = {
    "GITHUB_ACTIONS": "true",
    "CI": "true",
    "WEEKLY_RUNNER_ENVIRONMENT": "github-hosted",
    "RUNNER_OS": "macOS",
    "WEEKLY_INSTALL_TRIAL": "true",
    "GITHUB_RUN_ID": "1234",
    "GITHUB_WORKSPACE": "/runner/work/velocetty",
    "RUNNER_TEMP": "/runner/temp",
}
TAG = "weekly-2026-12-28"
PREVIOUS_TAG = "weekly-2026-12-21"
CPU = "x86_64"


class MacInstallerTests(unittest.TestCase):
    def test_qualification_uses_explicit_environment_and_host_identity(self) -> None:
        calls = []

        def process(
            command: list[str | Path], **options: object
        ) -> subprocess.CompletedProcess[str]:
            calls.append((command, options))
            return subprocess.CompletedProcess(
                command, 0, stdout="Status: no signature\n"
            )

        result = mac.signature(Path("test.pkg"), process, HOSTED)
        self.assertEqual(result["state"], "unsigned")
        self.assertEqual(calls[0][1]["env"]["GITHUB_ACTIONS"], "true")
        self.assertEqual(calls[0][1]["env"]["LC_ALL"], "C")
        ports = mac.MacPorts(
            process,
            mac.MacPaths(Path("/no-install"), mac.RECEIPT),
            501,
            mac.HostContext("Linux", HOSTED),
            TAG,
        )

        with self.assertRaisesRegex(ValueError, "host operating system"):
            mac.qualify(Path("old.pkg"), Path("new.pkg"), CPU, ports)

        self.assertEqual(len(calls), 1)

    def test_installed_version_uses_explicit_week_and_checks_architecture(self) -> None:
        with TemporaryDirectory() as folder:
            app = Path(folder) / "Hyper.app"
            info = app / "Contents/Info.plist"
            info.parent.mkdir(parents=True)

            def process(
                command: list[str | Path], **options: object
            ) -> subprocess.CompletedProcess[str]:
                return subprocess.CompletedProcess(command, 0, stdout="receipt info\n")

            ports = mac.MacPorts(
                process,
                mac.MacPaths(app, mac.RECEIPT),
                501,
                mac.HostContext("Darwin", HOSTED),
                TAG,
            )
            for version_tag, expected in (
                (PREVIOUS_TAG, "26.12.21"),
                (TAG, "26.12.28"),
            ):
                info.write_bytes(
                    plistlib.dumps(
                        {
                            "CFBundleShortVersionString": expected,
                            "CFBundleIdentifier": mac.RECEIPT,
                        }
                    )
                )
                with patch("macos_installer.architecture", return_value=CPU):
                    self.assertEqual(
                        mac.read_back_version(version_tag, CPU, ports), expected
                    )
            info.write_bytes(
                plistlib.dumps(
                    {
                        "CFBundleShortVersionString": "26.12.21",
                        "CFBundleIdentifier": mac.RECEIPT,
                    }
                )
            )
            with (
                patch("macos_installer.architecture", return_value=CPU),
                self.assertRaisesRegex(ValueError, "installed version"),
            ):
                mac.read_back_version(TAG, CPU, ports)

    def test_unsigned_is_distinct_from_unverifiable(self) -> None:
        result = subprocess.CompletedProcess([], 1, "Status: no signature")

        def process(
            *_args: object, **_kwargs: object
        ) -> subprocess.CompletedProcess[str]:
            return result

        self.assertEqual(
            mac.signature(Path("test.pkg"), process, {})["state"], "unsigned"
        )
        result.stdout = "bad package"
        with self.assertRaises(subprocess.CalledProcessError):
            mac.signature(Path("test.pkg"), process, {})


if __name__ == "__main__":
    unittest.main()
