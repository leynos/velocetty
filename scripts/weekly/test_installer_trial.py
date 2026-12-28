"""Check weekly installer trials with injected process and filesystem ports."""

import json
import os
import plistlib
import shutil
import stat
import subprocess
import tarfile
import tempfile
import unittest
from contextlib import chdir
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from unittest.mock import patch

import installer_trial as trial
import linux_installer as linux
import macos_installer as mac
from artifacts import digest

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
        for key in (
            "GITHUB_ACTIONS",
            "WEEKLY_RUNNER_ENVIRONMENT",
            "RUNNER_OS",
            "WEEKLY_INSTALL_TRIAL",
        ):
            with self.subTest(key=key), self.assertRaises(ValueError):
                trial.hosted_runner("linux", {**HOSTED, key: ""})
        with self.assertRaises(ValueError):
            trial.hosted_runner("macos", HOSTED)

    def test_windows_arm64_uses_portable_zip_smoke_without_installer_claims(self):
        import native

        with TemporaryDirectory() as folder:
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
            with (
                chdir(root),
                patch.dict(os.environ, windows_host, clear=True),
                patch("installer_trial.platform.machine", return_value="ARM64"),
                patch.object(native, "smoke", return_value=root / "Hyper.exe") as smoke,
            ):
                trial.qualify(TAG, "windows", "aarch64")

            self.assertEqual(smoke.call_count, 2)
            self.assertEqual(
                [invocation.args[0].name for invocation in smoke.call_args_list],
                [previous.name, current.name],
            )
            evidence = json.loads(
                (root / "target/qualification/windows-aarch64.json").read_text(
                    encoding="utf-8"
                )
            )
            self.assertEqual(evidence["delivery"], "portable")
            self.assertTrue(
                evidence["extracted"]
                and evidence["cleaned_up"]
                and evidence["launch_succeeded"]
                and evidence["pty_smoke"]
            )
            self.assertEqual(evidence["package"]["name"], current.name)
            self.assertEqual(evidence["package"]["sha256"], digest(current))
            self.assertFalse(
                {"installed", "removed", "upgraded_from", "upgrade_succeeded"}
                & evidence.keys()
            )


class FakeLinuxTrial:
    """Route installer commands through disposable filesystem fixtures."""

    def __init__(self, source_tree, install_root):
        self.source_tree = source_tree
        self.install_root = install_root
        self.installed = False
        self.calls = []

    def process(self, command, **options):
        command = list(command)
        self.calls.append((tuple(command), options))
        for handler in (
            self._package_query,
            self._container_command,
            self._install_command,
            self._archive_command,
        ):
            result = handler(command)
            if result is not None:
                return result
        return subprocess.CompletedProcess(command, 0)

    def _package_query(self, command):
        return (
            self._rpm_query(command)
            or self._debian_architecture(command)
            or self._installed_status(command)
        )

    @staticmethod
    def _rpm_query(command):
        if command[:3] == ["rpm", "-qp", "--qf"]:
            version = "1.0" if Path(command[-1]).name == "old.rpm" else "2.0"
            return subprocess.CompletedProcess(
                command, 0, stdout=f"hyper {CPU} {version}\n"
            )
        return None

    @staticmethod
    def _debian_architecture(command):
        if command[:2] == ["dpkg-deb", "-f"]:
            return subprocess.CompletedProcess(command, 0, stdout="amd64\n")
        return None

    def _installed_status(self, command):
        if command and command[0] == "dpkg-query":
            status = 0 if self.installed else 1
            output = "install ok installed" if self.installed else ""
            return subprocess.CompletedProcess(command, status, stdout=output)
        return None

    def _container_command(self, command):
        if command[:2] == ["docker", "create"]:
            return subprocess.CompletedProcess(command, 0, stdout="trial\n")
        if command[:2] == ["docker", "inspect"]:
            return subprocess.CompletedProcess(command, 0, stdout="0")
        if command[:3] == ["docker", "cp", "trial:/upgraded"]:
            shutil.copytree(self.source_tree, Path(command[3]), symlinks=True)
        return None

    def _install_command(self, command):
        if command[:4] == ["sudo", "apt-get", "install", "--yes"]:
            shutil.copytree(self.source_tree, self.install_root, symlinks=True)
            self.installed = True
        elif command[:4] == ["sudo", "apt-get", "purge", "--yes"]:
            shutil.rmtree(self.install_root)
            self.installed = False
        else:
            return None
        return subprocess.CompletedProcess(command, 0)

    @staticmethod
    def _archive_command(command):
        if command[:2] == ["tar", "-xzf"]:
            with tarfile.open(command[2]) as archive:
                archive.extractall(command[4], filter="data")
        else:
            return None
        return subprocess.CompletedProcess(command, 0)

    def sandbox_stat(self, _path):
        source = self.source_tree / "chrome-sandbox"
        return SimpleNamespace(st_mode=source.stat().st_mode, st_uid=0, st_gid=0)


class LinuxTransactionTests(unittest.TestCase):
    def test_rpm_transaction_exports_only_after_success_and_always_cleans_up(self):
        for status in ("0", "1"):
            with self.subTest(status=status), TemporaryDirectory() as folder:
                calls = []

                def process(command, _calls=calls, _status=status, **options):
                    _calls.append((tuple(command), options))
                    if command[:2] == ["docker", "create"]:
                        return subprocess.CompletedProcess(command, 0, stdout="trial\n")
                    if command[:2] == ["docker", "inspect"]:
                        return subprocess.CompletedProcess(command, 0, stdout=_status)
                    return subprocess.CompletedProcess(command, 0)

                request = linux.RpmTransaction(
                    Path("old.rpm"), Path("new.rpm"), ("one", "two")
                )
                output = Path(folder)
                if status == "0":
                    linux.transaction(request, output, process)
                    self.assertIn(
                        (
                            ("docker", "cp", "trial:/upgraded", output / "Hyper"),
                            {"check": True, "timeout": 600},
                        ),
                        calls,
                    )
                else:
                    with self.assertRaisesRegex(ValueError, "transaction failed"):
                        linux.transaction(request, output, process)
                    self.assertNotIn("trial:/upgraded", str(calls))
                self.assertEqual(calls[-1][0], ("docker", "rm", "--force", "trial"))

    def test_rpm_rejects_wrong_architecture_before_installing(self):
        def wrong_arch(command, **options):
            return subprocess.CompletedProcess(command, 0, stdout="hyper aarch64 4.0")

        with self.assertRaisesRegex(ValueError, "RPM target"):
            linux.rpm_version(Path("previous.rpm"), CPU, wrong_arch)

    def test_sandbox_requires_root_owned_setuid_helper(self):
        path = Path("chrome-sandbox")
        for mode, uid, gid, accepted in (
            (stat.S_IFREG | 0o4755, 0, 0, True),
            (stat.S_IFREG | 0o755, 0, 0, False),
            (stat.S_IFREG | 0o4755, 1000, 0, False),
            (stat.S_IFREG | 0o4755, 0, 1000, False),
            (stat.S_IFDIR | 0o4755, 0, 0, False),
        ):
            with self.subTest(mode=mode, uid=uid, gid=gid):
                info = SimpleNamespace(st_mode=mode, st_uid=uid, st_gid=gid)
                check = lambda _path, _info=info: _info
                if accepted:
                    linux._verify_sandbox(path, check)
                else:
                    expected = (
                        "Invalid installed sandbox helper"
                        if stat.S_ISDIR(mode)
                        else "root:root mode 4755"
                    )
                    with self.assertRaisesRegex(ValueError, expected):
                        linux._verify_sandbox(path, check)

    def test_tree_comparison_checks_bytes_modes_and_symlink_targets(self):
        with TemporaryDirectory() as folder:
            root = Path(folder)
            left, right = root / "left", root / "right"
            for tree in (left, right):
                (tree / "resources").mkdir(parents=True)
                (tree / "resources/app.bin").write_bytes(b"contents")
                (tree / "resources/app.bin").chmod(0o755)
                (tree / "current").symlink_to("resources/app.bin")
            linux.compare_trees(left, right)
            (right / "resources/app.bin").write_bytes(b"changed")
            with self.assertRaisesRegex(ValueError, "file bytes differ"):
                linux.compare_trees(left, right)
            (right / "resources/app.bin").write_bytes(b"contents")
            (right / "current").unlink()
            (right / "current").symlink_to("missing")
            with self.assertRaisesRegex(ValueError, "symlink differs"):
                linux.compare_trees(left, right)

    def test_local_and_root_processes_are_rejected_before_any_runner_call(self):
        calls = []
        ports = linux.LinuxTrialPorts(
            lambda command, **options: calls.append(command),
            linux.LinuxPaths(Path("dist"), Path("/opt/Hyper")),
            os.lstat,
        )
        with patch.dict(os.environ, {}, clear=True), self.assertRaises(ValueError):
            linux.qualify(Path("old.rpm"), Path("new.rpm"), CPU, ports=ports)
        self.assertEqual(calls, [])
        with (
            patch.dict(os.environ, HOSTED, clear=True),
            patch("linux_installer.platform.system", return_value="Linux"),
            patch("linux_installer.os.geteuid", return_value=0),
            self.assertRaisesRegex(ValueError, "ordinary user"),
        ):
            linux.qualify(Path("old.rpm"), Path("new.rpm"), CPU, ports=ports)
        self.assertEqual(calls, [])

    def test_qualification_compares_all_trees_and_launches_only_installed_deb(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            dist = root / "dist"
            dist.mkdir()
            install_root = root / "opt/Hyper"
            deb = dist / "Hyper-26.12.28-x64.deb"
            deb.write_bytes(b"deb fixture")
            old_rpm, current_rpm = root / "old.rpm", root / "current.rpm"
            old_rpm.write_bytes(b"old rpm")
            current_rpm.write_bytes(b"new rpm")
            portable = current_rpm.with_suffix(".tar.gz")
            source_tree = root / "source/Hyper"
            write_install_tree(source_tree)
            with tarfile.open(portable, "w:gz") as archive:
                archive.add(source_tree, arcname=".")

            trial = FakeLinuxTrial(source_tree, install_root)
            ports = linux.LinuxTrialPorts(
                trial.process,
                linux.LinuxPaths(dist, install_root),
                trial.sandbox_stat,
            )
            with (
                patch.dict(os.environ, HOSTED, clear=True),
                patch("linux_installer.platform.system", return_value="Linux"),
                patch("linux_installer.os.geteuid", return_value=1000),
            ):
                result = linux.qualify(old_rpm, current_rpm, CPU, ports=ports)

            self.assertEqual(result["upgraded_from"], "1.0")
            self.assertTrue(result["pty_smoke"])
            launch = next(
                command for command, _ in trial.calls if command[0] == "xvfb-run"
            )
            self.assertEqual(
                launch[:4], ("xvfb-run", "-a", "bun", "test/e2e/weekly-smoke.ts")
            )
            self.assertEqual(launch[4], install_root / "hyper")
            self.assertFalse(
                any(
                    command[0] == "sudo" and "bun" in command
                    for command, _ in trial.calls
                )
            )
            self.assertFalse(trial.installed)
            self.assertFalse(install_root.exists())


def write_install_tree(root: Path) -> None:
    root.mkdir(parents=True)
    (root / "hyper").write_bytes(b"electron binary")
    (root / "hyper").chmod(0o755)
    (root / "chrome-sandbox").write_bytes(b"sandbox binary")
    (root / "chrome-sandbox").chmod(0o4755)
    (root / "resources").mkdir()
    (root / "resources/app.bin").write_bytes(b"resource")
    (root / "resources/app.bin").chmod(0o644)
    (root / "current").symlink_to("hyper")


class MacInstallerTests(unittest.TestCase):
    def test_installed_version_and_architecture_are_read_after_install(self):
        with tempfile.TemporaryDirectory() as folder:
            app = Path(folder) / "Hyper.app"
            info = app / "Contents/Info.plist"
            info.parent.mkdir(parents=True)
            package = Path("Velocetty-weekly-2026-12-28-macos-x86_64.pkg")

            def process(command, **options):
                return subprocess.CompletedProcess(command, 0, stdout="receipt info\n")

            ports = mac.MacPorts(process, mac.MacPaths(app, mac.RECEIPT), 501)
            for version, accepted in (("26.12.21", False), ("26.12.28", True)):
                info.write_bytes(
                    plistlib.dumps(
                        {
                            "CFBundleShortVersionString": version,
                            "CFBundleIdentifier": mac.RECEIPT,
                        }
                    )
                )
                with patch("macos_installer.architecture", return_value=CPU):
                    if accepted:
                        self.assertEqual(
                            mac.read_back_version(package, CPU, ports), version
                        )
                    else:
                        with self.assertRaisesRegex(ValueError, "installed version"):
                            mac.read_back_version(package, CPU, ports)

    def test_unsigned_is_distinct_from_unverifiable(self):
        result = subprocess.CompletedProcess([], 1, "Status: no signature")
        process = lambda *_args, **_kwargs: result
        self.assertEqual(mac.signature(Path("test.pkg"), process)["state"], "unsigned")
        result.stdout = "bad package"
        with self.assertRaises(subprocess.CalledProcessError):
            mac.signature(Path("test.pkg"), process)


if __name__ == "__main__":
    unittest.main()
