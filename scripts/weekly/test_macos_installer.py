"""Exercise macOS installer qualification with injected process ports."""

import plistlib
import subprocess
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

import macos_installer as mac
from test_macos_installer_fakes import FakeMacBehaviour, FakeMacProcess
from trial_io import TrialIO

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
    def setUp(self) -> None:
        self.temporary = TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name)

    def qualification_fixture(
        self,
        name: str,
        behaviour: FakeMacBehaviour | None = None,
    ) -> tuple[Path, Path, Path, FakeMacProcess, mac.MacPorts]:
        root = self.root / name
        root.mkdir()
        app = root / "Hyper.app"
        previous = root / "previous.pkg"
        current = root / "current.pkg"
        process = FakeMacProcess(
            app,
            previous,
            current,
            FakeMacBehaviour() if behaviour is None else behaviour,
        )
        ports = mac.MacPorts(
            process,
            mac.MacPaths(app, mac.RECEIPT),
            501,
            mac.HostContext("Darwin", HOSTED),
            TAG,
            TrialIO(
                lambda parent: TemporaryDirectory(dir=parent),
                lambda _message, _path: None,
            ),
        )
        return previous, current, app, process, ports

    def qualify(
        self, previous: Path, current: Path, ports: mac.MacPorts
    ) -> dict[str, object]:
        with patch.object(mac, "architecture", return_value=CPU):
            return mac.qualify(previous, current, CPU, ports)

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
            with (
                patch("macos_installer.architecture", return_value="aarch64"),
                self.assertRaisesRegex(ValueError, "Wrong installed CPU"),
            ):
                mac.read_back_version(TAG, CPU, ports)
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

    def test_qualify_installs_upgrades_smokes_and_removes_the_application(self) -> None:
        previous, current, app, process, ports = self.qualification_fixture("success")

        result = self.qualify(previous, current, ports)

        self.assertEqual(result["upgraded_from"], "26.12.21")
        self.assertEqual(result["upgraded_to"], "26.12.28")
        self.assertTrue(result["installed"])
        self.assertTrue(result["removed"])
        self.assertTrue(result["upgrade_succeeded"])
        self.assertTrue(result["pty_smoke"])
        self.assertEqual(result["signature"]["state"], "unsigned")
        self.assertNotEqual(result["upgraded_from"], result["upgraded_to"])
        self.assertFalse(app.exists())

        commands = [tuple(map(str, command)) for command, _ in process.calls]
        self.assertEqual(
            commands[:7],
            [
                ("pkgutil", "--pkgs"),
                ("pkgutil", "--check-signature", str(current)),
                ("sudo", "installer", "-pkg", str(previous), "-target", "/"),
                ("pkgutil", "--pkg-info", mac.RECEIPT),
                ("sudo", "installer", "-pkg", str(current), "-target", "/"),
                ("pkgutil", "--pkg-info", mac.RECEIPT),
                (
                    "bun",
                    "test/e2e/weekly-smoke.ts",
                    str(app / "Contents/MacOS/Hyper"),
                ),
            ],
        )
        self.assertEqual(commands[7][:3], ("sudo", "mv", str(app)))
        self.assertEqual(commands[8][:4], ("sudo", "chown", "-R", "501"))
        self.assertEqual(
            commands[9:],
            [
                ("pkgutil", "--pkgs"),
                ("sudo", "pkgutil", "--forget", mac.RECEIPT),
                ("pkgutil", "--pkgs"),
            ],
        )

    def test_qualify_rejects_preexisting_application_or_receipt_before_install(
        self,
    ) -> None:
        for existing in ("application", "receipt"):
            with self.subTest(existing=existing):
                previous, current, app, process, ports = self.qualification_fixture(
                    f"existing-{existing}",
                    FakeMacBehaviour(receipt_present=existing == "receipt"),
                )
                if existing == "application":
                    app.mkdir()

                with self.assertRaisesRegex(ValueError, f"Existing {existing}"):
                    self.qualify(previous, current, ports)

                self.assertFalse(
                    any(
                        command[:2] == ["sudo", "installer"]
                        for command, _ in process.calls
                    )
                )
                self.assertEqual(
                    len(process.calls), 0 if existing == "application" else 1
                )

    def test_qualify_rejects_unchanged_bundle_and_still_cleans_up(self) -> None:
        previous, current, app, process, ports = self.qualification_fixture(
            "unchanged", FakeMacBehaviour(same_version=True)
        )

        # read_back_version normally rejects an unchanged release tag first.
        with (
            patch.object(mac, "desktop_version", return_value="26.12.21"),
            self.assertRaisesRegex(ValueError, "Unchanged macOS bundle"),
        ):
            self.qualify(previous, current, ports)

        self.assertFalse(app.exists())
        self.assertFalse(any(command[0] == "bun" for command, _ in process.calls))
        commands = [command for command, _ in process.calls]
        self.assertIn(["sudo", "pkgutil", "--forget", mac.RECEIPT], commands)

    def test_qualify_cleans_up_after_upgrade_or_terminal_smoke_failure(self) -> None:
        for failure in ("upgrade", "smoke"):
            with self.subTest(failure=failure):
                previous, current, app, process, ports = self.qualification_fixture(
                    f"failure-{failure}", FakeMacBehaviour(fail_at=failure)
                )

                with self.assertRaises(subprocess.CalledProcessError) as raised:
                    self.qualify(previous, current, ports)

                self.assertEqual(raised.exception.cmd, process.failure_command)
                self.assertFalse(app.exists())
                commands = [command for command, _ in process.calls]
                self.assertIn(["sudo", "pkgutil", "--forget", mac.RECEIPT], commands)
                self.assertTrue(
                    any(command[:2] == ["sudo", "mv"] for command, _ in process.calls)
                )

    def test_qualify_fails_when_application_or_receipt_survives_cleanup(self) -> None:
        for retained, expected in (
            ("application", "Application still installed"),
            ("receipt", "Receipt retained"),
        ):
            with self.subTest(retained=retained):
                previous, current, _app, process, ports = self.qualification_fixture(
                    f"retained-{retained}",
                    FakeMacBehaviour(
                        retain_app=retained == "application",
                        retain_receipt=retained == "receipt",
                    ),
                )

                with self.assertRaisesRegex(ValueError, expected):
                    self.qualify(previous, current, ports)

                commands = [command for command, _ in process.calls]
                self.assertIn(["sudo", "pkgutil", "--forget", mac.RECEIPT], commands)


if __name__ == "__main__":
    unittest.main()
