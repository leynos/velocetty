"""Verify the complete weekly package set and select managed retention candidates."""

import re
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import date
from hashlib import sha256
from itertools import chain, product

FORMATS = {"linux": ("tar.gz", "rpm"), "windows": ("msi", "zip"), "macos": ("pkg",)}
ARCHES = ("x86_64", "aarch64")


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
    """Return the current package names for one native target."""
    week(tag)
    require(platform in FORMATS, f"Unsupported platform: {platform}")
    require(arch in ARCHES, "Unsupported architecture")
    extensions = FORMATS[platform]
    if platform == "windows" and arch == "aarch64":
        extensions = ("zip",)
    return {f"Velocetty-{tag}-{platform}-{arch}.{ext}" for ext in extensions}


@dataclass(frozen=True)
class Package:
    """The trusted native job records package identity after smoke checks."""

    name: str
    platform: str
    arch: str
    commit: str
    checksum: str
    smoke: bool


def expected_packages(tag: str) -> set[str]:
    """Return the exact nine-package matrix for a current weekly release."""
    return set().union(*(names(tag, os, arch) for os, arch in product(FORMATS, ARCHES)))


def legacy_expected_packages(tag: str) -> set[str]:
    """Return the former ten-package matrix for verifying existing releases."""
    arm_msi = f"Velocetty-{tag}-windows-aarch64.msi"
    return expected_packages(tag) | {arm_msi}


def check_package(item: Package, tag: str, sha: str, hashes: dict[str, str]):
    """Reject receipts copied across jobs or changed after native smoke."""
    require(item.platform in FORMATS, f"Invalid platform: {item.name}")
    require(item.arch in ARCHES, f"Invalid architecture: {item.name}")
    require(
        item.name in names(tag, item.platform, item.arch),
        f"Mislabelled package: {item.name}",
    )
    require(item.commit == sha, f"Wrong commit: {item.name}")
    require(item.smoke is True, f"Missing smoke result: {item.name}")
    require(item.name in hashes, f"Missing package: {item.name}")
    require(hashes[item.name] == item.checksum, f"Checksum mismatch: {item.name}")


def manifest(
    packages: list[Package], hashes: dict[str, str], tag: str, sha: str
) -> str:
    """Return SHA256SUMS only for an exact set of nine verified receipts."""
    require(re.fullmatch("[0-9a-f]{40}", sha), "Invalid commit")
    missing = expected_packages(tag)
    extra = hashes.keys() - missing
    require(not extra, f"Unexpected packages: {sorted(extra)}")
    lines = []
    for item in packages:
        require(item.name in missing, f"Unexpected or duplicate package: {item.name}")
        check_package(item, tag, sha, hashes)
        missing.remove(item.name)
        lines.append(f"{item.checksum}  {item.name}\n")
    require(not missing, f"Incomplete weekly matrix: {sorted(missing)}")
    return "".join(sorted(lines))


@dataclass(frozen=True)
class WeeklyRelease:
    """Immutable publication state. Preserve duplicate names and incomplete uploads."""

    identity: int
    tag: str
    commit: str
    published: bool
    ownership_confirmed: bool
    assets: tuple[tuple[str, str], ...]


def owned(release: WeeklyRelease) -> bool:
    return release.ownership_confirmed


def managed(release: WeeklyRelease) -> bool:
    """Recognize only published weekly releases owned by automation."""
    if not release.published or not owned(release):
        return False
    try:
        week(release.tag)
    except ValueError:
        return False
    return True


def validate_owner(release: WeeklyRelease, sha: str):
    """Protect manual drafts and retries with a different target."""
    week(release.tag)
    require(owned(release), f"Unmanaged release: {release.tag}")
    require(release.commit == sha, f"Different weekly commit: {release.tag}")


def verify_assets(release: WeeklyRelease, expected: dict[str, str]):
    """Require exactly one uploaded asset per expected digest."""
    actual = dict(release.assets)
    added = sorted(actual.keys() - expected.keys())
    missing = sorted(expected.keys() - actual.keys())
    changed = sorted(
        name
        for name in actual.keys() & expected.keys()
        if actual[name] != expected[name]
    )
    duplicates = sorted(
        name for name in actual if sum(key == name for key, _ in release.assets) > 1
    )
    if actual != expected or duplicates:
        raise ValueError(
            f"Remote assets differ for {release.tag}: added {added}, missing {missing}, changed {changed}, duplicate {duplicates}"
        )


def complete(release: WeeklyRelease) -> bool:
    """Recognize exact current or historical asset matrices for retention."""
    current = expected_packages(release.tag) | {"SHA256SUMS"}
    legacy = legacy_expected_packages(release.tag) | {"SHA256SUMS"}
    valid = {
        name
        for name, digest in release.assets
        if re.fullmatch("sha256:[0-9a-f]{64}", digest)
    }
    return len(release.assets) == len(valid) and valid in (current, legacy)


def verify_complete(release: WeeklyRelease, sums: str):
    """Match the published checksum file to all uploaded asset digests."""
    require(complete(release), f"Incomplete weekly: {release.tag}")
    assets = dict(release.assets)
    expected = {name: digest for name, digest in release.assets if name != "SHA256SUMS"}
    lines = sums.splitlines()
    require(len(lines) == len(expected), f"Invalid SHA256SUMS: {release.tag}")
    actual = {}
    for line in lines:
        match = re.fullmatch(r"([0-9a-f]{64})  (.+)", line)
        require(match is not None, f"Invalid SHA256SUMS: {release.tag}")
        digest, name = match.groups()
        require(name not in actual, f"Duplicate SHA256SUMS entry: {name}")
        actual[name] = "sha256:" + digest
    require(actual == expected, f"SHA256SUMS differs from remote assets: {release.tag}")
    expected_sums_digest = "sha256:" + sha256(sums.encode("utf-8")).hexdigest()
    require(
        assets["SHA256SUMS"] == expected_sums_digest,
        f"SHA256SUMS asset digest mismatch: {release.tag}",
    )


def managed_weeks(pages: Sequence[Sequence[WeeklyRelease]]) -> dict[str, WeeklyRelease]:
    """Coalesce repeated page entries without conflating distinct releases."""
    by_tag = {}
    for release in chain.from_iterable(pages):
        if not managed(release):
            continue
        if by_tag.setdefault(release.tag, release) != release:
            raise ValueError(f"Ambiguous weekly: {release.tag}")
    return by_tag


def retention(
    pages: Sequence[Sequence[WeeklyRelease]], verified_tag: str | None
) -> list[WeeklyRelease]:
    """Only the newest verified week can initiate pruning of older complete weeks."""
    if verified_tag is None:
        return []
    by_tag = managed_weeks(pages)
    if max(by_tag, default=None) != verified_tag:
        return []
    ordered = [
        by_tag[tag] for tag in sorted(by_tag, reverse=True) if complete(by_tag[tag])
    ]
    if not ordered or ordered[0].tag != verified_tag:
        return []
    return ordered[6:]
