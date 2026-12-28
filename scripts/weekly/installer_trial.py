"""Generate installer evidence on a fresh GitHub-hosted machine for one target."""

import json
import os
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
    """Encode the Monday in three MSI comparison fields, e.g. 26.12.28."""
    day = week(tag)
    require(2000 <= day.year < 2100, "Outside the weekly installer version range")
    return f"{day.year - 2000}.{day.month}.{day.day}"


def installer(tag: str, system: str, arch: str, folder: Path) -> Path:
    """Select the single installer alongside the portable format, if present."""
    (filename,) = (
        name for name in names(tag, system, arch) if name.endswith(SUFFIX[system])
    )
    return folder / filename


def hosted_runner(system: str, environment: dict[str, str]) -> None:
    """Refuse system installation outside the disposable qualification job."""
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
    """Run the matching adapter and retain its evidence outside the upload set."""
    hosted_runner(system, dict(os.environ))
    if system == "windows":
        from windows_installer import qualify as trial
    elif system == "macos":
        from macos_installer import qualify as trial
    else:
        from linux_installer import qualify as trial

    previous = previous_tag(tag)
    old = installer(previous, system, arch, Path("target/previous"))
    current = installer(tag, system, arch, Path("target/weekly"))
    checksum = digest(current)
    result = trial(old.resolve(strict=True), current.resolve(strict=True), arch)
    require(checksum == digest(current), "Installer changed during qualification")
    evidence = {
        **result,
        "tag": tag,
        "previous_tag": previous,
        "commit": os.environ["GITHUB_SHA"],
        "platform": system,
        "arch": arch,
        "installer": {"name": current.name, "sha256": checksum},
    }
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
