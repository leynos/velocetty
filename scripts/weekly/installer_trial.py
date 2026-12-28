"""Generate native package evidence on a fresh GitHub-hosted machine."""

import json
import os
import platform
import subprocess
import sys
from datetime import timedelta
from pathlib import Path

from artifacts import digest
from policy import names, require, week

SUFFIX = {"linux": ".rpm", "macos": ".pkg", "windows": ".msi"}


def previous_tag(tag: str) -> str:
    """Use the preceding Monday even across a year boundary."""
    return f"weekly-{week(tag) - timedelta(days=7)}"


def desktop_version(tag: str) -> str:
    """Encode the Monday in three package version fields, e.g. 26.12.28."""
    day = week(tag)
    require(2000 <= day.year < 2100, "Outside the weekly installer version range")
    return f"{day.year - 2000}.{day.month}.{day.day}"


def qualified_package(tag: str, system: str, arch: str, folder: Path) -> Path:
    """Select the installer or portable ZIP qualified for one native target."""
    suffix = ".zip" if system == "windows" and arch == "aarch64" else SUFFIX[system]
    (filename,) = (name for name in names(tag, system, arch) if name.endswith(suffix))
    return folder / filename


def _portable_trial(previous: Path, current: Path, arch: str, commit: str):
    """Extract and PTY-smoke both Windows ARM64 ZIPs without claiming installation."""
    import native

    root = Path.cwd()
    context = native.NativeContext(
        "windows",
        arch,
        native.Runner(commit, platform.machine()),
        native.NativePaths(
            root / "cache",
            root / "dist",
            root / "target/weekly",
            root / "node_modules/electron/dist",
        ),
        subprocess.run,
    )
    previous_digest = digest(previous)
    current_digest = digest(current)
    native.smoke(previous, context)
    native.smoke(current, context)
    require(digest(previous) == previous_digest, "Previous ZIP changed during smoke")
    require(digest(current) == current_digest, "Current ZIP changed during smoke")
    return {
        "delivery": "portable",
        "extracted": True,
        "cleaned_up": True,
        "launch_succeeded": True,
        "pty_smoke": True,
        "signature": {
            "state": "unsigned",
            "disclosure": "Portable ZIP is unsigned; no installer signature is present.",
        },
    }


def hosted_runner(system: str, environment: dict[str, str]) -> None:
    """Refuse qualification commands outside the disposable hosted job."""
    expected = {"windows": "Windows", "linux": "Linux", "macos": "macOS"}
    require(environment.get("GITHUB_ACTIONS") == "true", "Requires GitHub Actions")
    require(
        environment.get("WEEKLY_RUNNER_ENVIRONMENT") == "github-hosted",
        "Requires a hosted VM",
    )
    require(environment.get("RUNNER_OS") == expected[system], "Wrong operating system")
    require(
        environment.get("WEEKLY_INSTALL_TRIAL") == "true", "Installer trial not enabled"
    )


def qualify(tag: str, system: str, arch: str) -> None:
    """Run installer lifecycle or portable smoke and retain its exact receipt."""
    hosted_runner(system, dict(os.environ))
    previous = previous_tag(tag)
    old = qualified_package(previous, system, arch, Path("target/previous"))
    current = qualified_package(tag, system, arch, Path("target/weekly"))
    checksum = digest(current)
    if system == "windows" and arch == "aarch64":
        result = _portable_trial(
            old.resolve(strict=True),
            current.resolve(strict=True),
            arch,
            os.environ["GITHUB_SHA"],
        )
        evidence = {
            **result,
            "tag": tag,
            "previous_tag": previous,
            "commit": os.environ["GITHUB_SHA"],
            "platform": system,
            "arch": arch,
            "package": {"name": current.name, "sha256": checksum},
        }
    else:
        if system == "windows":
            from windows_installer import qualify as trial
        elif system == "macos":
            from macos_installer import qualify as trial
        else:
            from linux_installer import qualify as trial

        result = trial(old.resolve(strict=True), current.resolve(strict=True), arch)
        evidence = {
            **result,
            "delivery": "installer",
            "tag": tag,
            "previous_tag": previous,
            "commit": os.environ["GITHUB_SHA"],
            "platform": system,
            "arch": arch,
            "installer": {"name": current.name, "sha256": checksum},
        }
    require(checksum == digest(current), "Package changed during qualification")
    folder = Path("target/qualification")
    folder.mkdir(parents=True, exist_ok=True)
    (folder / f"{system}-{arch}.json").write_text(
        json.dumps(evidence), encoding="utf-8"
    )


if __name__ == "__main__":
    if sys.argv[1] == "versions":
        current = sys.argv[2]
        prior = previous_tag(current)
        print(f"PREVIOUS_WEEK={prior}")
        print(f"PREVIOUS_VERSION={desktop_version(prior)}")
        print(f"CURRENT_VERSION={desktop_version(current)}")
    else:
        qualify(*sys.argv[1:])
