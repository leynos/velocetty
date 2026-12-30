"""Qualify Fedora RPM upgrades and sandboxed Debian launches on hosted VMs."""

import os
import stat
import subprocess
from collections.abc import Callable, Mapping
from pathlib import Path
from typing import NamedTuple

from native import (
    PackageMetadataPorts,
    ProcessRunner,
    command_output,
    extract_package,
    installer_architectures,
    run_command,
)
from policy import require
from runner_facts import hosted_runner_policy, runner_facts
from tree_compare import _compare_regular_file, compare_trees
from trial_io import TrialIO

IMAGE = "quay.io/fedora/fedora:43"
INSTALL_ROOT = Path("/opt/Hyper")
TRANSACTION = """
set -euo pipefail
dnf -y -q install gtk3 libnotify nss libXScrnSaver libXtst xdg-utils at-spi2-core libuuid alsa-lib mesa-libgbm
echo "RPM trial: install previous" >&2
rpm -i /previous.rpm
test "$(rpm -q --qf '%{VERSION}' hyper)" = "$1"
test -x /opt/Hyper/hyper
echo "RPM trial: upgrade" >&2
rpm -U /current.rpm
test "$(rpm -q --qf '%{VERSION}' hyper)" = "$2"
echo "RPM trial: verify upgrade" >&2
rpm -V hyper
cp -a /opt/Hyper /upgraded
echo "RPM trial: clean up" >&2
rpm -e hyper
test ! -e /opt/Hyper/hyper
test ! -e /usr/bin/hyper && test ! -L /usr/bin/hyper
test ! -e /usr/share/applications/hyper.desktop
"""


class LinuxPaths(NamedTuple):
    dist: Path
    install_root: Path


class RpmTransaction(NamedTuple):
    previous: Path
    current: Path
    versions: tuple[str, str]


class LinuxTrialPorts(NamedTuple):
    process: ProcessRunner
    paths: LinuxPaths
    sandbox_stat: Callable[[Path], os.stat_result]
    host: "HostContext"
    io: TrialIO = TrialIO()


class HostContext(NamedTuple):
    system: str
    uid: int
    environment: Mapping[str, str]


def rpm_version(package: Path, arch: str, process: ProcessRunner) -> str:
    """Read an RPM version after checking its package name and architecture.

    Parameters
    ----------
    package : Path
        Local RPM artifact to inspect without installing it on the host.
    arch : str
        Expected RPM architecture label, such as ``x86_64`` or ``aarch64``.
    process : ProcessRunner
        Checked process adapter used for the ``rpm -qp`` metadata query.

    Returns
    -------
    str
        Version reported by the package after its name and architecture match.

    Raises
    ------
    ValueError
        If RPM metadata is empty, malformed or identifies another target.
    subprocess.CalledProcessError
        If the RPM metadata query exits unsuccessfully.
    subprocess.TimeoutExpired
        If the query exceeds the process adapter's timeout.
    OSError
        If the RPM executable or package cannot be accessed.

    Examples
    --------
    >>> rpm_version(Path("current.rpm"), "x86_64", process)
    '4.0.0'
    """
    spec = "%{NAME} %{ARCH} %{VERSION}"
    name, cpu, version = command_output(
        process, "rpm", "-qp", "--qf", spec, package
    ).split()
    require((name, cpu) == ("hyper", arch), "Unexpected RPM target")
    return version


def _current_debian_package(dist: Path, arch: str) -> Path:
    """Select the unique current Debian side effect for the native build tree."""
    label = {"x86_64": "x64", "aarch64": "arm64"}[arch]
    candidates = tuple(dist.glob(f"Hyper-*-{label}.deb"))
    require(
        len(candidates) == 1
        and candidates[0].is_file()
        and not candidates[0].is_symlink(),
        f"Expected one current {label} Debian package in {dist}",
    )
    # APT interprets dist/name.deb as a package and release selector.
    return candidates[0].resolve(strict=True)


def transaction(request: RpmTransaction, folder: Path, process: ProcessRunner) -> None:
    """Upgrade RPMs in Fedora and export the verified application tree.

    Parameters
    ----------
    request : RpmTransaction
        Previous and current RPM paths with their expected versions.
    folder : Path
        Existing output directory receiving the exported tree as ``Hyper``.
    process : ProcessRunner
        Process adapter used for Docker lifecycle, copy and inspection commands.

    Returns
    -------
    None
        The upgraded tree is copied into *folder* after the container reports
        success. The Fedora container is removed on both success and failure.

    Raises
    ------
    ValueError
        If Docker returns no container ID or the Fedora transaction fails.
    subprocess.CalledProcessError
        If a Docker command exits unsuccessfully.
    subprocess.TimeoutExpired
        If a Docker command exceeds its timeout.
    OSError
        If Docker or one of the RPM artifacts cannot be accessed.

    Examples
    --------
    >>> transaction(request, Path("target/rpm"), process)
    """
    old, new = request.versions
    container = command_output(
        process,
        "docker",
        "create",
        "--entrypoint",
        "/bin/bash",
        IMAGE,
        "-c",
        TRANSACTION,
        "weekly",
        old,
        new,
    ).strip()
    require(bool(container), "Missing container ID")
    try:
        run_command(
            process, "docker", "cp", request.previous, f"{container}:/previous.rpm"
        )
        run_command(
            process, "docker", "cp", request.current, f"{container}:/current.rpm"
        )
        run_command(process, "docker", "start", "--attach", container)
        status = command_output(
            process, "docker", "inspect", "--format", "{{.State.ExitCode}}", container
        )
        require(status == "0", "Fedora transaction failed")
        run_command(process, "docker", "cp", f"{container}:/upgraded", folder / "Hyper")
    finally:
        run_command(process, "docker", "rm", "--force", container)


def _package_status(process: ProcessRunner) -> str | None:
    """Keep incomplete packages distinct from an absent package.

    For example, an unpacked package blocks a new trial, but an unpacked
    package left by this trial still needs cleanup.
    """
    result = process(
        ["dpkg-query", "-W", "--showformat=${Status}", "hyper"],
        check=False,
        timeout=60,
        capture_output=True,
        text=True,
    )
    if result.returncode == 0:
        return result.stdout.strip()
    if result.returncode == 1:
        return None
    raise subprocess.CalledProcessError(
        result.returncode, result.args, result.stdout, result.stderr
    )


def _verify_sandbox(
    path: Path, stat_path: Callable[[Path], os.stat_result] = os.lstat
) -> None:
    """Require the installed helper to have the Chromium setuid contract."""
    info = stat_path(path)
    require(stat.S_ISREG(info.st_mode), f"Invalid installed sandbox helper: {path}")
    require(
        (info.st_uid, info.st_gid, stat.S_IMODE(info.st_mode)) == (0, 0, 0o4755),
        f"Installed sandbox helper must be root:root mode 4755: {path}",
    )


def _launch_terminal(process: ProcessRunner, root: Path) -> None:
    """Exercise a terminal through the normal sandboxed entry point."""
    run_command(
        process, "xvfb-run", "-a", "bun", "test/e2e/weekly-smoke.ts", root / "hyper"
    )


def _swap_helpers_and_launch(
    process: ProcessRunner, roots: tuple[Path, ...], io: TrialIO
) -> None:
    """Use the installed helper for byte-identical, user-owned extractions."""
    installed, *exports = roots
    _launch_terminal(process, installed)
    installed_helper = installed / "chrome-sandbox"
    for root in exports:
        helper = root / "chrome-sandbox"
        # Docker exports and ordinary tar extraction cannot preserve root
        # ownership. Never grant a new privilege to a user-owned file.
        _compare_regular_file(Path("chrome-sandbox"), helper, installed_helper, True)
        with io.workspace(root.parent) as backup:
            saved = helper.rename(Path(backup) / helper.name)
            try:
                helper.symlink_to(installed_helper)
                _launch_terminal(process, root)
            finally:
                saved.replace(helper)


def _install_debian_trial(
    package: Path,
    rpm_tree: Path,
    portable: Path,
    ports: LinuxTrialPorts,
) -> None:
    root = ports.paths.install_root
    ports.io.report("Debian trial: install", None)
    process = ports.process
    try:
        run_command(
            process,
            "sudo",
            "apt-get",
            "install",
            "--yes",
            "--no-install-recommends",
            package,
        )
        ports.io.report("Debian trial: verify", None)
        require(
            _package_status(process) == "install ok installed",
            "Debian package did not install",
        )
        _verify_sandbox(root / "chrome-sandbox", ports.sandbox_stat)
        compare_trees(rpm_tree, root)
        with ports.io.workspace(None) as folder:
            portable_root = Path(folder) / "application"
            portable_root.mkdir()
            with extract_package(portable, portable_root, process) as portable_tree:
                compare_trees(portable_tree, root, allow_installed_sandbox_mode=True)
                ports.io.report("Debian trial: check terminal", None)
                _swap_helpers_and_launch(
                    process, (root, rpm_tree, portable_tree), ports.io
                )
    finally:
        ports.io.report("Debian trial: clean up", None)
        if _package_status(process) is not None:
            run_command(process, "sudo", "apt-get", "purge", "--yes", "hyper")
    require(_package_status(process) is None, "Debian package remains installed")
    require(not root.exists(), f"Installed application tree remains: {root}")


def _inspect_packages(
    previous: Path, current: Path, arch: str, ports: LinuxTrialPorts
) -> tuple[str, str, Path, Path]:
    require(_package_status(ports.process) is None, "Existing Hyper Debian package")
    require(not ports.paths.install_root.exists(), "Existing /opt/Hyper tree")
    old = rpm_version(previous, arch, ports.process)
    new = rpm_version(current, arch, ports.process)
    require(old != new, "Identical RPM versions")
    run_command(ports.process, "rpm", "--checksig", current)
    deb = _current_debian_package(ports.paths.dist, arch)
    metadata = installer_architectures(
        deb, "linux", ports.paths.dist, PackageMetadataPorts(ports.process)
    )
    require(
        metadata.declared_architectures == frozenset({arch}),
        "Wrong Debian architecture",
    )
    portable = current.with_suffix(".tar.gz")
    require(
        portable.is_file() and not portable.is_symlink(),
        f"Missing portable package: {portable}",
    )
    return old, new, deb, portable


def qualify(
    previous: Path,
    current: Path,
    arch: str,
    ports: LinuxTrialPorts,
) -> dict[str, object]:
    """Qualify Linux installers and sandboxed launches on a disposable runner.

    Parameters
    ----------
    previous : Path
        Verified previous-week RPM used as the upgrade starting point.
    current : Path
        Current-week RPM whose version, signature and installed result are
        checked.
    arch : str
        Native Linux architecture expected in RPM and Debian metadata.
    ports : LinuxTrialPorts
        Process, package paths, sandbox stat reader and host identity adapters.

    Returns
    -------
    dict[str, object]
        Trial evidence with previous and current versions, install/removal and
        upgrade observations, PTY smoke status, and signature disclosure.

    Raises
    ------
    ValueError
        If the runner or package is ineligible, a tree differs, or a required
        install, removal, sandbox or launch check fails.
    subprocess.CalledProcessError
        If Docker, RPM, APT, Xvfb or the terminal smoke command fails.
    subprocess.TimeoutExpired
        If a checked host command exceeds its timeout.
    OSError
        If a package artifact, installation tree or process cannot be accessed.

    Notes
    -----
    The trial requires a fresh GitHub-hosted Linux VM with matching ``RUNNER_OS``,
    ``GITHUB_ACTIONS=true``, ``CI=true``, ``WEEKLY_INSTALL_TRIAL=true``,
    ``WEEKLY_RUNNER_ENVIRONMENT=github-hosted`` and GitHub run identity values.
    It must run as an ordinary user, with Docker, sudo APT, Xvfb and Bun
    available. Previous/current RPMs, the current Debian package and portable
    archive must be staged before qualification.

    Examples
    --------
    >>> evidence = qualify(previous, current, "x86_64", ports)
    >>> evidence["pty_smoke"]
    True
    """
    hosted_runner_policy(
        "linux", runner_facts(ports.host.environment, ports.host.system, ports.host.uid)
    )
    old, new, deb, portable = _inspect_packages(previous, current, arch, ports)
    with ports.io.workspace(None) as folder:
        root = Path(folder)
        transaction(RpmTransaction(previous, current, (old, new)), root, ports.process)
        _install_debian_trial(deb, root / "Hyper", portable, ports)
    return {
        "upgraded_from": old,
        "upgraded_to": new,
        "installed": True,
        "removed": True,
        "upgrade_succeeded": True,
        "pty_smoke": True,
        "signature": {
            "state": "unsigned",
            "disclosure": "Unsigned RPM with package digests checked.",
        },
    }
