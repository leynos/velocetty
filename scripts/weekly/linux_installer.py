"""Qualify Fedora RPM upgrades and sandboxed Debian launches on hosted VMs."""

import os
import stat
import subprocess
import sys
import tempfile
from collections.abc import Callable, Mapping
from pathlib import Path
from typing import NamedTuple

from artifacts import digest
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


class HostContext(NamedTuple):
    system: str
    uid: int
    environment: Mapping[str, str]


def rpm_version(package: Path, arch: str, process: ProcessRunner) -> str:
    """Check RPM name and architecture before passing a local package to Fedora."""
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
    """Export only the verified upgraded RPM tree and always destroy Fedora."""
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


def _installed(process: ProcessRunner) -> bool:
    result = process(
        ["dpkg-query", "-W", "--showformat=${Status}", "hyper"],
        check=False,
        timeout=60,
        capture_output=True,
        text=True,
    )
    if result.returncode == 0:
        return result.stdout.strip() == "install ok installed"
    if result.returncode == 1:
        return False
    raise subprocess.CalledProcessError(
        result.returncode, result.args, result.stdout, result.stderr
    )


def _verify_sandbox(path: Path, stat_path=os.lstat) -> None:
    """Require the installed helper to have the Chromium setuid contract."""
    info = stat_path(path)
    require(stat.S_ISREG(info.st_mode), f"Invalid installed sandbox helper: {path}")
    require(
        (info.st_uid, info.st_gid, stat.S_IMODE(info.st_mode)) == (0, 0, 0o4755),
        f"Installed sandbox helper must be root:root mode 4755: {path}",
    )


def _tree_nodes(root: Path) -> dict[Path, Path]:
    require(not root.is_symlink() and root.is_dir(), f"Invalid package tree: {root}")
    return {path.relative_to(root): path for path in root.rglob("*")}


def _compare_regular_file(
    relative: Path,
    left: Path,
    right: Path,
    allow_installed_sandbox_mode: bool,
) -> None:
    left_mode = stat.S_IMODE(left.lstat().st_mode)
    right_mode = stat.S_IMODE(right.lstat().st_mode)
    sandbox_modes = (
        allow_installed_sandbox_mode
        and relative == Path("chrome-sandbox")
        and left_mode in {0o755, 0o4755}
        and right_mode == 0o4755
    )
    require(
        left_mode == right_mode or sandbox_modes,
        f"Package file mode differs: {relative}",
    )
    require(digest(left) == digest(right), f"Package file bytes differ: {relative}")


def _compare_entry(
    relative: Path,
    left: Path,
    right: Path,
    allow_installed_sandbox_mode: bool,
) -> None:
    left_info, right_info = left.lstat(), right.lstat()
    require(
        stat.S_IFMT(left_info.st_mode) == stat.S_IFMT(right_info.st_mode),
        f"Package entry type differs: {relative}",
    )
    if stat.S_ISLNK(left_info.st_mode):
        require(
            os.readlink(left) == os.readlink(right),
            f"Package symlink differs: {relative}",
        )
        return
    if stat.S_ISREG(left_info.st_mode):
        _compare_regular_file(relative, left, right, allow_installed_sandbox_mode)
        return
    if stat.S_ISDIR(left_info.st_mode):
        require(
            stat.S_IMODE(left_info.st_mode) == stat.S_IMODE(right_info.st_mode),
            f"Package directory mode differs: {relative}",
        )
        return
    raise ValueError(f"Unsupported package entry type: {relative}")


def compare_trees(
    left: Path, right: Path, *, allow_installed_sandbox_mode: bool = False
) -> None:
    """Compare trees; only the portable sandbox may gain the installed setuid bit.

    Debian and RPM metadata install chrome-sandbox root:root as 04755. The
    portable archive preserves the builder's executable 0755 mode. All bytes,
    links, other modes and entry types must still match.
    """
    left_nodes, right_nodes = _tree_nodes(left), _tree_nodes(right)
    require(
        stat.S_IMODE(left.stat().st_mode) == stat.S_IMODE(right.stat().st_mode),
        "Package root directory modes differ",
    )
    if left_nodes.keys() != right_nodes.keys():
        missing = sorted(str(path) for path in left_nodes.keys() - right_nodes.keys())
        extra = sorted(str(path) for path in right_nodes.keys() - left_nodes.keys())
        raise ValueError(
            f"Package tree entries differ: missing={missing}, extra={extra}"
        )
    for relative, left_path in left_nodes.items():
        _compare_entry(
            relative,
            left_path,
            right_nodes[relative],
            allow_installed_sandbox_mode,
        )


def _launch_terminal(process: ProcessRunner, root: Path) -> None:
    """Exercise a terminal through the normal sandboxed entry point."""
    run_command(
        process, "xvfb-run", "-a", "bun", "test/e2e/weekly-smoke.ts", root / "hyper"
    )


def _launch_payloads(process: ProcessRunner, roots: tuple[Path, ...]) -> None:
    """Use the installed helper for byte-identical, user-owned extractions."""
    installed, *exports = roots
    _launch_terminal(process, installed)
    installed_helper = installed / "chrome-sandbox"
    for root in exports:
        helper = root / "chrome-sandbox"
        # Docker exports and ordinary tar extraction cannot preserve root
        # ownership. Never grant a new privilege to a user-owned file.
        _compare_regular_file(Path("chrome-sandbox"), helper, installed_helper, True)
        with tempfile.TemporaryDirectory(dir=root.parent) as backup:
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
    print("Debian trial: install", file=sys.stderr, flush=True)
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
        print("Debian trial: verify", file=sys.stderr, flush=True)
        require(_installed(process), "Debian package did not install")
        _verify_sandbox(root / "chrome-sandbox", ports.sandbox_stat)
        compare_trees(rpm_tree, root)
        with tempfile.TemporaryDirectory() as folder:
            portable_root = Path(folder) / "application"
            portable_root.mkdir()
            with extract_package(portable, portable_root, process) as portable_tree:
                compare_trees(portable_tree, root, allow_installed_sandbox_mode=True)
                print("Debian trial: check terminal", file=sys.stderr, flush=True)
                _launch_payloads(process, (root, rpm_tree, portable_tree))
    finally:
        print("Debian trial: clean up", file=sys.stderr, flush=True)
        if _installed(process):
            run_command(process, "sudo", "apt-get", "purge", "--yes", "hyper")
    require(not _installed(process), "Debian package remains installed")
    require(not root.exists(), f"Installed application tree remains: {root}")


def qualify(
    previous: Path,
    current: Path,
    arch: str,
    ports: LinuxTrialPorts,
) -> dict[str, object]:
    """Upgrade RPM in Fedora, compare Debian/portable trees, and smoke as a user."""
    hosted_runner_policy(
        "linux", runner_facts(ports.host.environment, ports.host.system, ports.host.uid)
    )
    require(not _installed(ports.process), "Existing Hyper Debian package")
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
    with tempfile.TemporaryDirectory() as folder:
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
