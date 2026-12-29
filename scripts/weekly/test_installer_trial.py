"""Check weekly installer trials with injected process and filesystem ports."""

import os
import shutil
import stat
import subprocess
import tarfile
import tempfile
import unittest
from datetime import date, timedelta
from functools import partial
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace

import linux_installer as linux
from policy import desktop_version, previous_tag
from runner_facts import hosted_runner_policy, runner_facts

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
        for outside in (first - week, last + week):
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
            "GITHUB_ACTIONS",
            "WEEKLY_RUNNER_ENVIRONMENT",
            "RUNNER_OS",
            "WEEKLY_INSTALL_TRIAL",
        ):
            with self.subTest(key=key), self.assertRaises(ValueError):
                hosted_runner_policy(
                    "linux", runner_facts({**HOSTED, key: ""}, "Linux", 1000)
                )
        with self.assertRaises(ValueError):
            hosted_runner_policy("macos", runner_facts(HOSTED, "Linux", 501))


class FakeLinuxTrial:
    """Route installer commands through disposable filesystem fixtures."""

    def __init__(self, source_tree: Path, install_root: Path) -> None:
        self.source_tree = source_tree
        self.install_root = install_root
        self.installed = False
        self.calls = []

    def process(
        self, command: list[str | Path], **options: object
    ) -> subprocess.CompletedProcess[str]:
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

    def _package_query(
        self, command: list[str | Path]
    ) -> subprocess.CompletedProcess[str] | None:
        return (
            self._rpm_query(command)
            or self._debian_architecture(command)
            or self._installed_status(command)
        )

    @staticmethod
    def _rpm_query(
        command: list[str | Path],
    ) -> subprocess.CompletedProcess[str] | None:
        if command[:3] == ["rpm", "-qp", "--qf"]:
            version = "1.0" if Path(command[-1]).name == "old.rpm" else "2.0"
            return subprocess.CompletedProcess(
                command, 0, stdout=f"hyper {CPU} {version}\n"
            )
        return None

    @staticmethod
    def _debian_architecture(
        command: list[str | Path],
    ) -> subprocess.CompletedProcess[str] | None:
        if command[:2] == ["dpkg-deb", "-f"]:
            return subprocess.CompletedProcess(command, 0, stdout="amd64\n")
        return None

    def _installed_status(
        self, command: list[str | Path]
    ) -> subprocess.CompletedProcess[str] | None:
        if command and command[0] == "dpkg-query":
            status = 0 if self.installed else 1
            output = "install ok installed" if self.installed else ""
            return subprocess.CompletedProcess(command, status, stdout=output)
        return None

    def _container_command(
        self, command: list[str | Path]
    ) -> subprocess.CompletedProcess[str] | None:
        if command[:2] == ["docker", "create"]:
            return subprocess.CompletedProcess(command, 0, stdout="trial\n")
        if command[:2] == ["docker", "inspect"]:
            return subprocess.CompletedProcess(command, 0, stdout="0")
        if command[:3] == ["docker", "cp", "trial:/upgraded"]:
            shutil.copytree(self.source_tree, Path(command[3]), symlinks=True)
        return None

    def _install_command(
        self, command: list[str | Path]
    ) -> subprocess.CompletedProcess[str] | None:
        if command[:4] == ["sudo", "apt-get", "install", "--yes"]:
            if not Path(command[-1]).is_absolute():
                raise AssertionError("APT needs an absolute local package path")
            shutil.copytree(self.source_tree, self.install_root, symlinks=True)
            self.installed = True
        elif command[:4] == ["sudo", "apt-get", "purge", "--yes"]:
            shutil.rmtree(self.install_root)
            self.installed = False
        else:
            return None
        return subprocess.CompletedProcess(command, 0)

    @staticmethod
    def _archive_command(
        command: list[str | Path],
    ) -> subprocess.CompletedProcess[str] | None:
        if command[:2] == ["tar", "-xzf"]:
            with tarfile.open(command[2]) as archive:
                archive.extractall(command[4], filter="data")
        else:
            return None
        return subprocess.CompletedProcess(command, 0)

    def sandbox_stat(self, _path: Path) -> SimpleNamespace:
        source = self.source_tree / "chrome-sandbox"
        return SimpleNamespace(st_mode=source.stat().st_mode, st_uid=0, st_gid=0)


class LinuxTransactionTests(unittest.TestCase):
    def test_rpm_transaction_exports_only_after_success_and_always_cleans_up(
        self,
    ) -> None:
        for status in ("0", "1"):
            with self.subTest(status=status), TemporaryDirectory() as folder:
                calls = []

                def record(
                    calls: list[tuple],
                    _status: str,
                    command: list[str | Path],
                    **options: object,
                ) -> subprocess.CompletedProcess[str]:
                    calls.append((tuple(command), options))
                    if command[:2] == ["docker", "create"]:
                        return subprocess.CompletedProcess(command, 0, stdout="trial\n")
                    if command[:2] == ["docker", "inspect"]:
                        return subprocess.CompletedProcess(command, 0, stdout=_status)
                    return subprocess.CompletedProcess(command, 0)

                process = partial(record, calls, status)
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

    def test_rpm_rejects_wrong_architecture_before_installing(self) -> None:
        def wrong_arch(
            command: list[str | Path], **options: object
        ) -> subprocess.CompletedProcess[str]:
            return subprocess.CompletedProcess(command, 0, stdout="hyper aarch64 4.0")

        with self.assertRaisesRegex(ValueError, "RPM target"):
            linux.rpm_version(Path("previous.rpm"), CPU, wrong_arch)

    def test_sandbox_requires_root_owned_setuid_helper(self) -> None:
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

    def test_tree_comparison_checks_bytes_modes_and_symlink_targets(self) -> None:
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

    def test_local_and_root_processes_are_rejected_before_any_runner_call(self) -> None:
        calls = []
        ports = linux.LinuxTrialPorts(
            lambda command, **options: calls.append(command),
            linux.LinuxPaths(Path("dist"), Path("/opt/Hyper")),
            os.lstat,
            linux.HostContext("Linux", 1000, {}),
        )
        with self.assertRaises(ValueError):
            linux.qualify(
                Path("old.rpm"),
                Path("new.rpm"),
                CPU,
                ports._replace(host=linux.HostContext("Linux", 1000, {})),
            )
        self.assertEqual(calls, [])
        with self.assertRaisesRegex(ValueError, "ordinary user"):
            linux.qualify(
                Path("old.rpm"),
                Path("new.rpm"),
                CPU,
                ports._replace(host=linux.HostContext("Linux", 0, HOSTED)),
            )
        self.assertEqual(calls, [])

    def test_export_uses_the_verified_installed_helper_and_restores_on_failure(
        self,
    ) -> None:
        with TemporaryDirectory() as folder:
            installed, exported = Path(folder) / "installed", Path(folder) / "exported"
            write_install_tree(installed)
            write_install_tree(exported)
            helper = exported / "chrome-sandbox"
            helper.chmod(0o755)
            original = helper.stat()

            def launch(args: list[str | Path], **kwargs: object) -> None:
                if args[-1] == exported / "hyper":
                    self.assertTrue(helper.samefile(installed / "chrome-sandbox"))
                    raise RuntimeError("smoke failed")

            with self.assertRaisesRegex(RuntimeError, "smoke failed"):
                linux._swap_helpers_and_launch(
                    launch, (installed, exported), linux.TrialIO()
                )
            self.assertFalse(helper.is_symlink())
            self.assertEqual(original.st_ino, helper.stat().st_ino)
            self.assertEqual(original.st_mode, helper.stat().st_mode)

    def test_qualification_compares_and_launches_all_three_trees(self) -> None:
        with tempfile.TemporaryDirectory(dir=Path.cwd()) as folder:
            root = Path(folder)
            dist = (root / "dist").relative_to(Path.cwd())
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
                linux.HostContext("Linux", 1000, HOSTED),
            )
            result = linux.qualify(
                old_rpm,
                current_rpm,
                CPU,
                ports=ports,
            )

            self.assertEqual(result["upgraded_from"], "1.0")
            self.assertTrue(result["pty_smoke"])
            launches = [cmd for cmd, _ in trial.calls if cmd[0] == "xvfb-run"]
            self.assertEqual(len(launches), 3)
            self.assertEqual(launches[0][4], install_root / "hyper")
            self.assertEqual(launches[1][4].parts[-2:], ("Hyper", "hyper"))
            self.assertEqual(launches[2][4].parts[-2:], ("application", "hyper"))
            self.assertEqual(len({cmd[4] for cmd in launches}), 3)
            for launch in launches:
                self.assertEqual(
                    launch[:4], ("xvfb-run", "-a", "bun", "test/e2e/weekly-smoke.ts")
                )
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


if __name__ == "__main__":
    unittest.main()
