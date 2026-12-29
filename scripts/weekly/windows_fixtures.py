"""Model MSI qualification with a deterministic, offline process runner."""

import json
import subprocess
from dataclasses import dataclass
from pathlib import Path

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
