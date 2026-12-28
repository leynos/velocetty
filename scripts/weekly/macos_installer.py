"""Qualify a weekly PKG on a disposable GitHub-hosted macOS runner."""

import os
import plistlib
import subprocess
import tempfile
from pathlib import Path

from installer_trial import desktop_version, hosted_runner
from native import architecture, run, run_output
from policy import require

APP = Path("/Applications/Hyper.app")
RECEIPT = "co.zeit.hyper"


def install(package: Path, arch: str) -> str:
    """Read back the installed bundle and compare its version with the requested week."""
    run("sudo", "installer", "-pkg", package, "-target", "/")
    run("pkgutil", "--pkg-info", RECEIPT)
    require(not APP.is_symlink(), "Unexpected application link")
    info = plistlib.loads((APP / "Contents/Info.plist").read_bytes())
    require(info["CFBundleIdentifier"] == RECEIPT, "Wrong installed bundle")
    version = info["CFBundleShortVersionString"]
    tag = package.name.removeprefix("Velocetty-").split("-macos-")[0]
    require(version == desktop_version(tag), "Unexpected installed version")
    require(
        architecture(APP / "Contents/MacOS/Hyper", "macos") == arch,
        "Wrong installed CPU",
    )
    return version


def signature(package: Path) -> dict:
    """Record only a verified signature or an explicit unsigned status."""
    result = subprocess.run(
        ["pkgutil", "--check-signature", package],
        capture_output=True,
        text=True,
        timeout=60,
        check=False,
        env={**os.environ, "LC_ALL": "C"},
    )
    if "Status: no signature" in result.stdout:
        return {"state": "unsigned", "disclosure": "Unsigned macOS installer."}
    result.check_returncode()
    require("Status: signed" in result.stdout, "Unknown PKG signature status")
    return {
        "state": "signed",
        "disclosure": "pkgutil verified the installer signature.",
    }


def qualify(previous: Path, current: Path, arch: str) -> dict:
    """Upgrade a fresh application and move only the test bundle out of Applications."""
    hosted_runner("macos", dict(os.environ))
    require(not APP.exists() and not APP.is_symlink(), "Existing application")
    require(
        RECEIPT not in run_output("pkgutil", "--pkgs").splitlines(), "Existing receipt"
    )
    status = signature(current)
    old = install(previous, arch)
    new = install(current, arch)
    require(old != new, "Unchanged macOS bundle")
    run("bun", "test/e2e/weekly-smoke.ts", APP / "Contents/MacOS/Hyper")
    with tempfile.TemporaryDirectory() as folder:
        run("sudo", "mv", APP, Path(folder) / APP.name)
        run("sudo", "chown", "-R", str(os.getuid()), folder)
    run("sudo", "pkgutil", "--forget", RECEIPT)
    require(not APP.exists(), "Application still installed")
    require(
        RECEIPT not in run_output("pkgutil", "--pkgs").splitlines(), "Receipt retained"
    )
    return {
        "upgraded_from": old,
        "installed": True,
        "removed": True,
        "upgrade_succeeded": True,
        "pty_smoke": True,
        "signature": status,
    }
