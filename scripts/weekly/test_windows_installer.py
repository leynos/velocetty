"""Exercise MSI qualification with a deterministic, offline process runner."""

import json
import subprocess
import unittest
from contextlib import redirect_stderr
from dataclasses import dataclass
from io import StringIO
from pathlib import Path
from tempfile import TemporaryDirectory

import windows_installer

HOSTED_WINDOWS = {
    "CI": "true",
    "GITHUB_ACTIONS": "true",
    "GITHUB_RUN_ID": "12345",
    "GITHUB_WORKSPACE": "workspace",
    "RUNNER_TEMP": "runner-temp",
    "RUNNER_OS": "Windows",
    "WEEKLY_INSTALL_TRIAL": "true",
    "WEEKLY_RUNNER_ENVIRONMENT": "github-hosted",
}


@dataclass(frozen=True)
class RunnerOptions:
    previous: Path
    current: Path
    root: Path
    previous_metadata: dict[str, str] | None = None
    current_metadata: dict[str, str] | None = None
    signatures: tuple[str, str] = ("NotSigned", "NotSigned")
    executable_arch: str = "x86_64"
    fail_smoke: bool = False


def metadata(
    version: str, product_code: str, template: str = "x64;1033"
) -> dict[str, str]:
    return {
        "ProductName": "Hyper",
        "ProductVersion": version,
        "ProductCode": product_code,
        "UpgradeCode": "{11111111-2222-3333-4444-555555555555}",
        "Template": template,
        "MainComponentCode": "{AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE}",
    }


def pe_header(arch: str) -> bytes:
    machine = {"x86_64": 0x8664, "aarch64": 0xAA64}[arch]
    return (
        b"MZ"
        + bytes(58)
        + (64).to_bytes(4, "little")
        + b"PE\0\0"
        + machine.to_bytes(2, "little")
    )


class OfflineInstallerRunner:
    def __init__(self, options: RunnerOptions) -> None:
        previous = options.previous
        current = options.current
        self.metadata = {
            str(previous): options.previous_metadata or metadata("1.2.0.0", "{OLD}"),
            str(current): options.current_metadata or metadata("1.2.1.0", "{NEW}"),
        }
        self.signatures = dict(
            zip((str(previous), str(current)), options.signatures, strict=True)
        )
        self.executable = options.root / "install" / "Hyper.exe"
        self.executable_arch = options.executable_arch
        self.fail_smoke = options.fail_smoke
        self.active: dict[str, dict[str, str]] = {}
        self.calls: list[tuple[list[str], dict[str, object]]] = []
        self.events: list[str] = []

    def __call__(
        self, command: list[str], **options: object
    ) -> subprocess.CompletedProcess[str]:
        self.calls.append((command, options))
        if command[0] == "powershell.exe":
            return self._powershell(command)
        if command[0] == "msiexec.exe":
            self._msiexec(command)
            return subprocess.CompletedProcess(command, 0, stdout="", stderr="")
        if command[0] == "bun":
            self.events.append("pty-smoke")
            if self.fail_smoke:
                if options.get("stderr") != subprocess.DEVNULL:
                    options["stderr"].write(b"PTY smoke failed: launch")
                raise subprocess.CalledProcessError(1, command)
            return subprocess.CompletedProcess(command, 0, stdout="", stderr="")
        raise AssertionError(f"Unexpected command from offline runner: {command[0]}")

    def _powershell(self, command: list[str]) -> subprocess.CompletedProcess[str]:
        script = command[-1]
        if "Read properties from the MSI database" in script:
            return self._metadata_response(command, script)
        if "Get-AuthenticodeSignature" in script:
            return self._signature_response(command, script)
        if "every registered product with this MSI UpgradeCode" in script:
            return self._related_products_response(command, script)
        if "Query Windows Installer" in script:
            return self._installed_product_response(command, script)
        raise AssertionError("Unexpected PowerShell probe")

    def _metadata_response(
        self, command: list[str], script: str
    ) -> subprocess.CompletedProcess[str]:
        value = self.metadata[self._package_in(script)]
        # Windows PowerShell emits a null COM result before the scalar
        # property unless the query explicitly discards Execute's output.
        if "[void]$view.Execute()" not in script:
            value = {**value, "ProductName": [None, value["ProductName"]]}
        return self._completed(command, json.dumps(value))

    def _signature_response(
        self, command: list[str], script: str
    ) -> subprocess.CompletedProcess[str]:
        status = self.signatures[self._package_in(script)]
        return self._completed(command, status)

    def _related_products_response(
        self, command: list[str], script: str
    ) -> subprocess.CompletedProcess[str]:
        upgrade_code = next(
            item["UpgradeCode"]
            for item in self.metadata.values()
            if item["UpgradeCode"] in script
        )
        products = [
            item["ProductCode"]
            for item in self.active.values()
            if item["UpgradeCode"] == upgrade_code
        ]
        return self._completed(command, json.dumps({"productCodes": products}))

    def _installed_product_response(
        self, command: list[str], script: str
    ) -> subprocess.CompletedProcess[str]:
        code = next(
            item["ProductCode"]
            for item in self.metadata.values()
            if item["ProductCode"] in script
        )
        installed = self.active.get(code)
        value = {
            "installed": installed is not None,
            "version": "" if installed is None else installed["ProductVersion"],
            "executable": "" if installed is None else str(self.executable),
        }
        return self._completed(command, json.dumps(value))

    def _package_in(self, script: str) -> str:
        return next(package for package in self.metadata if package in script)

    def _msiexec(self, command: list[str]) -> None:
        mode, value = command[1:3]
        if mode == "/i":
            self._install(Path(value))
            return
        if mode == "/x":
            self._uninstall(value)
            return
        raise AssertionError(f"Unexpected Windows Installer mode: {mode}")

    def _install(self, package: Path) -> None:
        product = self.metadata[str(package)]
        for code, installed in tuple(self.active.items()):
            if installed["UpgradeCode"] == product["UpgradeCode"]:
                del self.active[code]
        self.active[product["ProductCode"]] = product
        self.executable.parent.mkdir(parents=True, exist_ok=True)
        self.executable.write_bytes(pe_header(self.executable_arch))
        self.events.append(f"install:{product['ProductVersion']}")

    def _uninstall(self, code: str) -> None:
        metadata_by_code = {
            item["ProductCode"]: item for item in self.metadata.values()
        }
        product = metadata_by_code[code]
        self.active.pop(code, None)
        if not self.active:
            self.executable.unlink(missing_ok=True)
        self.events.append(f"uninstall:{product['ProductVersion']}")

    @staticmethod
    def _completed(command: list[str], output: str) -> subprocess.CompletedProcess[str]:
        return subprocess.CompletedProcess(command, 0, stdout=output, stderr="")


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

    def test_native_trial_children_do_not_inherit_runner_pipes(self):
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

    def test_qualifies_upgrade_smoke_and_removal_with_unsigned_disclosure(self):
        runner = self.runner()

        result = self.qualify(runner)

        self.assertEqual(result["upgraded_from"], "1.2.0.0")
        self.assertTrue(result["installed"])
        self.assertTrue(result["removed"])
        self.assertTrue(result["upgrade_succeeded"])
        self.assertTrue(result["pty_smoke"])
        self.assertEqual(result["signature"]["state"], "unsigned")
        self.assertTrue(result["signature"]["disclosure"])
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

    def test_signed_receipt_discloses_both_valid_signatures(self):
        runner = self.runner(signatures=("Valid", "Valid"))

        result = self.qualify(runner)

        self.assertEqual(
            result["signature"],
            {
                "state": "signed",
                "disclosure": "Both MSI files have valid Authenticode signatures.",
            },
        )

    def test_arm64_msi_with_x64_template_fails_closed_before_install(self):
        runner = self.runner()

        with self.assertRaisesRegex(ValueError, "Wrong MSI architecture"):
            self.qualify(runner, arch="aarch64")

        self.assertFalse(any(call[0][0] == "msiexec.exe" for call in runner.calls))

    def test_equal_versions_are_not_accepted_as_an_upgrade(self):
        runner = self.runner(current_metadata=metadata("1.2.0.0", "{NEW}"))

        with self.assertRaisesRegex(ValueError, "must be newer"):
            self.qualify(runner)

        self.assertFalse(any(call[0][0] == "msiexec.exe" for call in runner.calls))

    def test_invalid_signature_is_rejected_before_install(self):
        runner = self.runner(signatures=("Valid", "HashMismatch"))

        with self.assertRaisesRegex(ValueError, "HashMismatch"):
            self.qualify(runner)

        self.assertFalse(any(call[0][0] == "msiexec.exe" for call in runner.calls))

    def test_wrong_installed_executable_architecture_fails_and_cleans_up(self):
        runner = self.runner(executable_arch="aarch64")

        with self.assertRaisesRegex(
            ValueError, "Wrong installed executable architecture"
        ):
            self.qualify(runner)

        self.assertEqual(runner.events[-1], "uninstall:1.2.0.0")
        self.assertFalse(runner.active)
        self.assertFalse(runner.executable.exists())

    def test_upgrade_failure_preserves_the_installer_log_after_cleanup(self):
        runner = self.runner()

        def fail_upgrade(command, **options):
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

    def test_progress_on_failed_smoke_identifies_cleanup_without_paths(self):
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

    def test_failed_pty_smoke_still_uninstalls_the_current_product(self):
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

    def test_local_or_self_hosted_calls_are_rejected_before_runner_use(self):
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

    def test_existing_product_is_preserved_and_no_installer_runs(self):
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
