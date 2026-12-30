"""Exercise MSI qualification with a deterministic, offline process runner."""

import subprocess
import unittest
from contextlib import contextmanager, redirect_stderr
from io import BytesIO, StringIO
from pathlib import Path
from tempfile import TemporaryDirectory

import windows_installer
from windows_fixtures import (
    HOSTED_WINDOWS,
    OfflineInstallerRunner,
    RunnerOptions,
    metadata,
    pe_header,
)


class WindowsInstallerQualification(unittest.TestCase):
    def setUp(self) -> None:
        self.temporary = TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name)
        self.previous = self.root / "previous.msi"
        self.current = self.root / "current.msi"
        self.previous.write_bytes(b"offline MSI placeholder")
        self.current.write_bytes(b"offline MSI placeholder")
        self.environment = {
            **HOSTED_WINDOWS,
            "GITHUB_WORKSPACE": str(self.root),
            "RUNNER_TEMP": str(self.root),
        }

    def qualify(
        self, runner: OfflineInstallerRunner, arch: str = "x86_64"
    ) -> dict[str, object]:
        return windows_installer.qualify(
            self.previous,
            self.current,
            arch,
            windows_installer.HostContext("Windows", self.environment, runner),
        )

    def runner(self, **options: object) -> OfflineInstallerRunner:
        return OfflineInstallerRunner(
            RunnerOptions(self.previous, self.current, self.root, **options)
        )

    def test_inspection_only_queries_windows_installer(self) -> None:
        runner = self.runner()
        host = windows_installer.HostContext("Windows", self.environment, runner)
        pair, _ = windows_installer.inspect_packages(
            self.previous, self.current, "x86_64", host
        )
        self.assertEqual(pair.current_path, self.current.resolve())
        self.assertFalse((self.root / "target").exists())
        self.assertTrue(runner.calls)
        for command, _ in runner.calls:
            self.assertEqual(command[0], "powershell.exe")
        self.assertFalse(runner.executable.exists())

    def test_trial_reserves_time_for_cleanup_and_diagnostics(self) -> None:
        runner = self.runner()
        self.qualify(runner)
        # Include one extra uninstall if both products survive a failed upgrade.
        timeouts = [options["timeout"] for _, options in runner.calls]
        uninstall = next(
            options["timeout"]
            for command, options in runner.calls
            if command[:2] == ["msiexec.exe", "/x"]
        )
        self.assertLess(sum(timeouts) + uninstall, 15 * 60)

    def test_native_trial_children_do_not_inherit_runner_pipes(self) -> None:
        runner = self.runner()
        self.qualify(runner)
        children = [
            options
            for command, options in runner.calls
            if command[0] in {"msiexec.exe", "bun"}
        ]
        self.assertEqual(len(children), 4)
        for options in children:
            for stream in ("stdin", "stdout"):
                self.assertEqual(options.get(stream), subprocess.DEVNULL)
            self.assertIsNotNone(options.get("stderr"))

    def test_qualifies_upgrade_smoke_and_removal_with_unsigned_disclosure(self) -> None:
        runner = self.runner()

        result = self.qualify(runner)

        self.assertEqual(result["upgraded_from"], "1.2.0.0")
        self.assertTrue(result["installed"])
        self.assertTrue(result["removed"])
        self.assertTrue(result["upgrade_succeeded"])
        self.assertTrue(result["pty_smoke"])
        self.assertEqual(result["signature"]["state"], "unsigned")
        self.assertEqual(
            result["signature"]["disclosure"],
            "At least one MSI is unsigned; this qualification does not verify "
            "publisher identity (previous=unsigned, current=unsigned).",
        )
        self.assertEqual(
            runner.events,
            [
                "install:1.2.0.0",
                "install:1.2.1.0",
                "pty-smoke",
                "uninstall:1.2.1.0",
            ],
        )
        self.assertFalse(runner.active)
        self.assertFalse(runner.executable.exists())

    def test_signed_receipt_discloses_both_valid_signatures(self) -> None:
        runner = self.runner(signatures=("Valid", "Valid"))

        result = self.qualify(runner)

        self.assertEqual(
            result["signature"],
            {
                "state": "signed",
                "disclosure": "Both MSI files have valid Authenticode signatures.",
            },
        )

    def test_arm64_msi_with_x64_template_fails_closed_before_install(self) -> None:
        runner = self.runner()

        with self.assertRaisesRegex(ValueError, "Wrong MSI architecture"):
            self.qualify(runner, arch="aarch64")

        self.assertFalse(any(call[0][0] == "msiexec.exe" for call in runner.calls))

    def test_equal_versions_are_not_accepted_as_an_upgrade(self) -> None:
        runner = self.runner(current_metadata=metadata("1.2.0.0", "{NEW}"))

        with self.assertRaisesRegex(ValueError, "must be newer"):
            self.qualify(runner)

        self.assertFalse(any(call[0][0] == "msiexec.exe" for call in runner.calls))

    def test_invalid_signature_is_rejected_before_install(self) -> None:
        runner = self.runner(signatures=("Valid", "HashMismatch"))

        with self.assertRaisesRegex(ValueError, "HashMismatch"):
            self.qualify(runner)

        self.assertFalse(any(call[0][0] == "msiexec.exe" for call in runner.calls))

    def test_wrong_installed_executable_architecture_fails_and_cleans_up(self) -> None:
        runner = self.runner(executable_arch="aarch64")

        with self.assertRaisesRegex(
            ValueError, "Wrong installed executable architecture"
        ):
            self.qualify(runner)

        self.assertEqual(runner.events[-1], "uninstall:1.2.0.0")
        self.assertFalse(runner.active)
        self.assertFalse(runner.executable.exists())

    def test_upgrade_failure_preserves_the_installer_log_after_cleanup(self) -> None:
        runner = self.runner()

        def fail_upgrade(
            command: list[str | Path], **options: object
        ) -> subprocess.CompletedProcess[str]:
            if command[:3] == ["msiexec.exe", "/i", str(self.current.resolve())]:
                Path(command[-1]).write_text("offline error", encoding="utf-8")
                raise subprocess.CalledProcessError(1603, command)
            return runner(command, **options)

        with self.assertRaises(subprocess.CalledProcessError):
            self.qualify(fail_upgrade)
        self.assertFalse(runner.active)
        logs = list((self.root / "target/msi-logs").glob("*/upgrade-current.log"))
        self.assertEqual(len(logs), 1)
        self.assertEqual(logs[0].read_text(encoding="utf-8"), "offline error")

    def test_progress_on_failed_smoke_identifies_cleanup_without_paths(self) -> None:
        progress = StringIO()
        with (
            redirect_stderr(progress),
            self.assertRaises(subprocess.CalledProcessError),
        ):
            self.qualify(self.runner(fail_smoke=True))
        self.assertEqual(
            progress.getvalue().splitlines(),
            [
                "MSI trial: inspect packages",
                "MSI trial: install previous",
                "MSI trial: verify previous",
                "MSI trial: upgrade",
                "MSI trial: verify upgrade",
                "MSI trial: check terminal",
                "MSI trial: clean up",
            ],
        )

    def test_failed_pty_smoke_still_uninstalls_the_current_product(self) -> None:
        runner = self.runner(fail_smoke=True)

        with self.assertRaises(subprocess.CalledProcessError):
            self.qualify(runner)

        logs = list((self.root / "target/msi-logs").glob("*/pty-smoke.log"))
        self.assertEqual(
            [log.read_bytes() for log in logs], [b"PTY smoke failed: launch"]
        )
        self.assertEqual(runner.events[-1], "uninstall:1.2.1.0")
        self.assertFalse(runner.active)
        self.assertFalse(runner.executable.exists())

    def test_failed_smoke_uses_the_injected_diagnostic_log_port(self) -> None:
        runner = self.runner(fail_smoke=True)
        logs: dict[Path, BytesIO] = {}

        @contextmanager
        def diagnostic_log(path: Path):
            stream = BytesIO()
            logs[path] = stream
            yield stream

        host = windows_installer.HostContext(
            "Windows",
            self.environment,
            runner,
            open_diagnostic_log=diagnostic_log,
        )
        with self.assertRaises(subprocess.CalledProcessError):
            windows_installer.qualify(self.previous, self.current, "x86_64", host)

        log_path = next(path for path in logs if path.name == "pty-smoke.log")
        self.assertEqual(logs[log_path].getvalue(), b"PTY smoke failed: launch")
        self.assertFalse(runner.active)
        self.assertFalse(runner.executable.exists())

    def test_local_or_self_hosted_calls_are_rejected_before_runner_use(self) -> None:
        calls: list[list[str]] = []

        def forbidden(
            command: list[str], **_: object
        ) -> subprocess.CompletedProcess[str]:
            calls.append(command)
            raise AssertionError("The guard must stop before launching a command")

        environment = {**self.environment, "WEEKLY_RUNNER_ENVIRONMENT": "self-hosted"}
        with self.assertRaisesRegex(ValueError, "disposable GitHub-hosted"):
            windows_installer.qualify(
                self.previous,
                self.current,
                "x86_64",
                windows_installer.HostContext("Windows", environment, forbidden),
            )

        self.assertEqual(calls, [])

    def test_existing_product_is_preserved_and_no_installer_runs(self) -> None:
        runner = self.runner()
        old_product = runner.metadata[str(self.previous)]
        runner.active[old_product["ProductCode"]] = old_product
        runner.executable.parent.mkdir(parents=True)
        runner.executable.write_bytes(pe_header("x86_64"))

        with self.assertRaisesRegex(RuntimeError, "related Hyper MSI"):
            self.qualify(runner)

        self.assertTrue(runner.executable.exists())
        self.assertIn(old_product["ProductCode"], runner.active)
        self.assertFalse(any(call[0][0] == "msiexec.exe" for call in runner.calls))


if __name__ == "__main__":
    unittest.main()
