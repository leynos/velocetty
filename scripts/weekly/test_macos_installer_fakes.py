"""Offline process behaviour for macOS installer qualification tests."""

import plistlib
import shutil
import subprocess
from dataclasses import dataclass
from pathlib import Path

import macos_installer as mac


@dataclass(frozen=True)
class FakeMacBehaviour:
    fail_at: str | None = None
    same_version: bool = False
    retain_app: bool = False
    retain_receipt: bool = False
    receipt_present: bool = False


class FakeMacProcess:
    def __init__(
        self,
        app: Path,
        previous: Path,
        current: Path,
        behaviour: FakeMacBehaviour,
    ) -> None:
        self.app = app
        self.previous = previous
        self.current = current
        self.behaviour = behaviour
        self.failure_command: list[str | Path] | None = None
        self.receipt_present = behaviour.receipt_present
        self.calls: list[tuple[list[str | Path], dict[str, object]]] = []

    def __call__(
        self, command: list[str | Path], **options: object
    ) -> subprocess.CompletedProcess[str]:
        self.calls.append((command, options))
        result = self._run(command)
        if options.get("check") and result.returncode:
            result.check_returncode()
        return result

    def _run(self, command: list[str | Path]) -> subprocess.CompletedProcess[str]:
        for handler in (
            self._package_query,
            self._signature_check,
            self._install,
            self._terminal_smoke,
            self._remove_application,
            self._remove_receipt,
        ):
            result = handler(command)
            if result is not None:
                return result
        return self._completed(command)

    def _package_query(
        self, command: list[str | Path]
    ) -> subprocess.CompletedProcess[str] | None:
        if command[:2] == ["pkgutil", "--pkgs"]:
            receipts = "com.apple.pkg.Other\n"
            if self.receipt_present:
                receipts += f"{mac.RECEIPT}\n"
            return self._completed(command, stdout=receipts)
        if command[:2] == ["pkgutil", "--pkg-info"]:
            return self._completed(command, stdout="package info\n")
        return None

    def _signature_check(
        self, command: list[str | Path]
    ) -> subprocess.CompletedProcess[str] | None:
        if command[:2] != ["pkgutil", "--check-signature"]:
            return None
        return self._completed(command, returncode=1, stdout="Status: no signature\n")

    def _install(
        self, command: list[str | Path]
    ) -> subprocess.CompletedProcess[str] | None:
        if command[:2] != ["sudo", "installer"]:
            return None
        package = Path(command[3])
        if self.behaviour.fail_at == "upgrade" and package == self.current:
            self.failure_command = command
            return self._completed(command, returncode=17)
        tag = "weekly-2026-12-21" if package == self.previous else "weekly-2026-12-28"
        version = "26.12.21" if tag == "weekly-2026-12-21" else "26.12.28"
        if self.behaviour.same_version:
            version = "26.12.21"
        info = self.app / "Contents/Info.plist"
        info.parent.mkdir(parents=True, exist_ok=True)
        info.write_bytes(
            plistlib.dumps(
                {
                    "CFBundleIdentifier": mac.RECEIPT,
                    "CFBundleShortVersionString": version,
                }
            )
        )
        self.receipt_present = True
        return self._completed(command)

    def _terminal_smoke(
        self, command: list[str | Path]
    ) -> subprocess.CompletedProcess[str] | None:
        if not command or command[0] != "bun":
            return None
        if self.behaviour.fail_at == "smoke":
            self.failure_command = command
            return self._completed(command, returncode=23)
        return self._completed(command)

    def _remove_application(
        self, command: list[str | Path]
    ) -> subprocess.CompletedProcess[str] | None:
        if command[:2] != ["sudo", "mv"]:
            return None
        if not self.behaviour.retain_app:
            destination = Path(command[3])
            destination.parent.mkdir(parents=True, exist_ok=True)
            shutil.move(str(self.app), str(destination))
        return self._completed(command)

    def _remove_receipt(
        self, command: list[str | Path]
    ) -> subprocess.CompletedProcess[str] | None:
        if command[:3] != ["sudo", "pkgutil", "--forget"]:
            return None
        if not self.behaviour.retain_receipt:
            self.receipt_present = False
        return self._completed(command)

    @staticmethod
    def _completed(
        command: list[str | Path],
        returncode: int = 0,
        stdout: str = "ok\n",
    ) -> subprocess.CompletedProcess[str]:
        return subprocess.CompletedProcess(
            command, returncode, stdout=stdout, stderr="synthetic failure\n"
        )
