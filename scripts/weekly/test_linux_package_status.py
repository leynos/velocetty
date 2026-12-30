"""Check the package-state guards without touching the runner's package database."""

import os
import subprocess
import unittest
from pathlib import Path
from unittest.mock import Mock

import linux_installer as linux


def ports(process: Mock) -> linux.LinuxTrialPorts:
    return linux.LinuxTrialPorts(
        process,
        linux.LinuxPaths(Path("dist"), Path("installed")),
        os.lstat,
        linux.HostContext("Linux", 1000, {}),
    )


class DebianStatusTests(unittest.TestCase):
    def test_registered_states_block_a_trial_before_any_install_or_cleanup(
        self,
    ) -> None:
        for status in (
            "install ok unpacked",
            "install ok half-configured",
            "install reinstreq half-installed",
            "deinstall ok config-files",
            "install ok installed",
            "",
        ):
            with self.subTest(status=status):
                query = subprocess.CompletedProcess([], 0, stdout=status)
                process = Mock(side_effect=[query])
                with self.assertRaisesRegex(ValueError, "Existing Hyper"):
                    linux._inspect_packages(
                        Path("old"), Path("new"), "x86_64", ports(process)
                    )
                self.assertEqual(process.call_count, 1)
                self.assertEqual(process.call_args.args[0][0], "dpkg-query")

    def test_partial_install_fails_verification_and_is_purged(self) -> None:
        partial = subprocess.CompletedProcess([], 0, stdout="install ok unpacked")
        ok = subprocess.CompletedProcess([], 0)
        process = Mock(side_effect=[ok, partial, partial, ok])
        with self.assertRaisesRegex(ValueError, "Debian package did not install"):
            linux._install_debian_trial(
                Path("new.deb"), Path("rpm"), Path("tar"), ports(process)
            )
        self.assertEqual(
            process.call_args.args[0], ["sudo", "apt-get", "purge", "--yes", "hyper"]
        )
