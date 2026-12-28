"""Exercise RPM transactions in Fedora and launch the upgraded payload on the host."""

import tempfile
from pathlib import Path

from native import run, run_output
from policy import require

IMAGE = "quay.io/fedora/fedora:43"
TRANSACTION = """
set -euo pipefail
dnf -y -q install gtk3 libnotify nss libXScrnSaver libXtst xdg-utils at-spi2-core libuuid alsa-lib mesa-libgbm
rpm -i /previous.rpm
test "$(rpm -q --qf '%{VERSION}' hyper)" = "$1"
test -x /opt/Hyper/hyper
rpm -U /current.rpm
test "$(rpm -q --qf '%{VERSION}' hyper)" = "$2"
rpm -V hyper
cp -a /opt/Hyper /upgraded
rpm -e hyper
test ! -e /opt/Hyper/hyper
test ! -e /usr/bin/hyper && test ! -L /usr/bin/hyper
test ! -e /usr/share/applications/hyper.desktop
"""


def rpm_version(package: Path, arch: str) -> str:
    """Check the name and architecture before passing a local RPM to Fedora."""
    spec = "%{NAME} %{ARCH} %{VERSION}"
    name, cpu, version = run_output("rpm", "-qp", "--qf", spec, package).split()
    require((name, cpu) == ("hyper", arch), "Unexpected RPM target")
    return version


def transaction(previous: Path, current: Path, versions: tuple[str, str], folder: Path):
    """Export only the verified upgraded tree and always destroy the container."""
    old, new = versions
    container = run_output(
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
        run("docker", "cp", previous, f"{container}:/previous.rpm")
        run("docker", "cp", current, f"{container}:/current.rpm")
        run("docker", "start", "--attach", container)
        status = run_output(
            "docker", "inspect", "--format", "{{.State.ExitCode}}", container
        )
        require(status.strip() == "0", "Fedora transaction failed")
        run("docker", "cp", f"{container}:/upgraded", folder / "Hyper")
    finally:
        run("docker", "rm", "--force", container)


def qualify(previous: Path, current: Path, arch: str) -> dict:
    """Test the installed bytes under Xvfb without granting Docker extra privileges."""
    old = rpm_version(previous, arch)
    new = rpm_version(current, arch)
    require(old != new, "Identical RPM versions")
    run("rpm", "--checksig", current)
    with tempfile.TemporaryDirectory() as folder:
        root = Path(folder)
        transaction(previous, current, (old, new), root)
        run("xvfb-run", "-a", "bun", "test/e2e/weekly-smoke.ts", root / "Hyper/hyper")
    return {
        "upgraded_from": old,
        "installed": True,
        "removed": True,
        "upgrade_succeeded": True,
        "pty_smoke": True,
        "signature": {
            "state": "unsigned",
            "disclosure": "Unsigned RPM with package digests checked.",
        },
    }
