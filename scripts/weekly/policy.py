"""Verify the complete weekly package set and select managed retention candidates."""

import re
from dataclasses import dataclass
from datetime import date
from hashlib import file_digest
from itertools import chain, product
from pathlib import Path

FORMATS = {"linux": ("tar.gz", "rpm"), "windows": ("msi", "zip"), "macos": ("pkg",)}
ARCHES = ("x86_64", "aarch64")
MARKER = "<!-- velocetty:weekly:v1 -->"


def require(condition, message: str) -> None:
    """Reject incomplete release evidence even under optimized Python."""
    if not condition:
        raise ValueError(message)


def week(tag: str) -> date:
    """Parse a Monday tag such as weekly-2026-12-21 without accepting suffixes."""
    require(re.fullmatch(r"weekly-\d{4}-\d{2}-\d{2}", tag), "Invalid weekly tag")
    day = date.fromisoformat(tag[7:])
    require(day.weekday() == 0, "Expected a Monday")
    return day


def names(tag: str, platform: str, arch: str) -> set[str]:
    """Return the required names for a native build, for example Linux RPM and tar."""
    week(tag)
    require(arch in ARCHES, "Unsupported architecture")
    return {f"Velocetty-{tag}-{platform}-{arch}.{ext}" for ext in FORMATS[platform]}


def digest(path: Path) -> str:
    """Hash the bytes that will be uploaded without buffering an entire installer."""
    require(not path.is_symlink(), "Symlink package")
    require(path.is_file(), "Expected a regular package")
    require(path.stat().st_size, "Empty package")
    with path.open("rb") as stream:
        return file_digest(stream, "sha256").hexdigest()


@dataclass(frozen=True)
class Package:
    """The trusted native job records identity after installation and PTY smoke."""

    name: str
    platform: str
    arch: str
    commit: str
    checksum: str
    smoke: bool


def expected_packages(tag: str) -> set[str]:
    """All ten names, including both Linux formats."""
    return set().union(*(names(tag, os, arch) for os, arch in product(FORMATS, ARCHES)))


def check_package(item: Package, tag: str, sha: str, root: Path):
    """Reject receipts copied across jobs or changed after native smoke."""
    require(item.name in names(tag, item.platform, item.arch), "Mislabelled package")
    require(item.commit == sha, "Wrong commit")
    require(item.smoke is True, "Missing smoke result")
    require(digest(root / item.name) == item.checksum, "Checksum mismatch")


def manifest(root: Path, packages: list[Package], tag: str, sha: str) -> str:
    """Return SHA256SUMS only when ten distinct packages match the selected commit."""
    require(re.fullmatch("[0-9a-f]{40}", sha), "Invalid commit")
    missing = expected_packages(tag)
    lines = []
    for item in packages:
        require(item.name in missing, "Unexpected or duplicate package")
        check_package(item, tag, sha, root)
        missing.remove(item.name)
        lines.append(f"{item.checksum}  {item.name}\n")
    require(not missing, "Incomplete weekly matrix")
    return "".join(sorted(lines))


def owned(release):
    """Require both the automation identity and marker on the first line."""
    return release.get("author", {}).get("login") == "github-actions[bot]" and (
        release.get("body") or ""
    ).startswith(MARKER + "\n")


def managed(release: dict) -> bool:
    """Recognize a published automation-owned weekly and ignore drafts and lookalikes."""
    if not release.items() >= {"draft": False, "prerelease": True}.items():
        return False
    if not owned(release):
        return False
    try:
        week(release.get("tag_name", ""))
    except ValueError:
        return False
    return True


def retention(pages: list[list[dict]], verified_tag: str | None) -> list[dict]:
    """Select older releases only after validating the newest successful weekly."""
    if verified_tag is None:
        return []
    by_tag = {
        release["tag_name"]: release
        for release in chain.from_iterable(pages)
        if managed(release)
    }
    ordered = sorted(by_tag, reverse=True)
    if not ordered or ordered[0] != verified_tag:
        return []
    return [by_tag[tag] for tag in ordered[6:]]
