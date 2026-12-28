"""Verify the complete weekly package set and select managed retention candidates."""

import re
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import date, timedelta
from hashlib import sha256
from itertools import chain, product

FORMATS = {"linux": ("tar.gz", "rpm"), "windows": ("msi", "zip"), "macos": ("pkg",)}
ARCHES = ("x86_64", "aarch64")
HOST_SYSTEMS = {"linux": "Linux", "macos": "Darwin", "windows": "Windows"}
RUNNER_SYSTEMS = {"linux": "Linux", "macos": "macOS", "windows": "Windows"}


@dataclass(frozen=True)
class ArchitectureLabels:
    aliases: frozenset[str]
    runner: frozenset[str]
    linux_build_tree: str
    debian_artifact: str
    snapshot_cache: str
    msi_summary: str
    conpty_directory: str


ARCHITECTURE_LABELS = {
    "x86_64": ArchitectureLabels(
        frozenset({"x86_64", "amd64", "x64", "intel64"}),
        frozenset({"amd64", "x86_64"}),
        "linux-unpacked",
        "x64",
        "x64",
        "x64",
        "win10-x64",
    ),
    "aarch64": ArchitectureLabels(
        frozenset({"aarch64", "arm64"}),
        frozenset({"arm64", "aarch64"}),
        "linux-arm64-unpacked",
        "arm64",
        "arm64",
        "arm64",
        "win10-arm64",
    ),
}


def architecture_labels(arch: str) -> ArchitectureLabels:
    """Return the shared external labels for one weekly CPU architecture."""
    require(arch in ARCHES, "Unsupported architecture")
    return ARCHITECTURE_LABELS[arch]


def canonical_architecture(value: str) -> str:
    """Map installer-specific labels to the weekly CPU names."""
    label = value.strip().split(";", 1)[0].lower()
    for arch, labels in ARCHITECTURE_LABELS.items():
        if label in labels.aliases:
            return arch
    raise ValueError(f"Unsupported installer architecture: {value}")


def architecture_for_label(value: str, field: str) -> str:
    """Resolve a label from one exact package metadata field."""
    label = value.strip().split(";", 1)[0].lower()
    for arch, labels in ARCHITECTURE_LABELS.items():
        if getattr(labels, field) == label:
            return arch
    raise ValueError(f"Unsupported installer architecture: {value}")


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


def previous_tag(tag: str) -> str:
    """Return the Monday immediately before a weekly tag."""
    return f"weekly-{week(tag) - timedelta(days=7)}"


def desktop_version(tag: str) -> str:
    """Encode the Monday in three package version fields, e.g. 26.12.28."""
    day = week(tag)
    require(2000 <= day.year < 2100, "Outside the weekly installer version range")
    return f"{day.year - 2000}.{day.month}.{day.day}"


def hosted_runner_policy(
    system: str,
    environment: Mapping[str, str],
    host_system: str,
    uid: int | None,
) -> None:
    """Require the native qualification job's hosted runner contract."""
    require(system in HOST_SYSTEMS, f"Unsupported installer platform: {system}")
    require(host_system == HOST_SYSTEMS[system], "Wrong host operating system")
    require(
        environment.get("GITHUB_ACTIONS", "").lower() == "true",
        "Requires GitHub Actions",
    )
    require(
        environment.get("WEEKLY_RUNNER_ENVIRONMENT") == "github-hosted",
        "Requires a disposable GitHub-hosted VM",
    )
    require(
        environment.get("RUNNER_OS") == RUNNER_SYSTEMS[system],
        "Wrong operating system",
    )
    require(
        environment.get("WEEKLY_INSTALL_TRIAL", "").lower() == "true",
        "Installer trial not enabled",
    )
    require(environment.get("CI", "").lower() == "true", "Requires a CI runner")
    require(
        all(
            environment.get(key)
            for key in ("GITHUB_RUN_ID", "GITHUB_WORKSPACE", "RUNNER_TEMP")
        ),
        "Missing hosted-runner identity",
    )
    if system == "linux":
        require(
            uid is not None and uid != 0,
            "The sandbox qualification must run as an ordinary user",
        )


def delivery(platform: str, arch: str) -> str:
    """Select installer or portable delivery for one supported target."""
    formats = formats_for_target(platform, arch)
    return "portable" if platform == "windows" and "msi" not in formats else "installer"


def package_suffix(platform: str, arch: str) -> str:
    """Select the installer or portable file used by a native qualification."""
    formats_for_target(platform, arch)
    if platform == "linux":
        return ".rpm"
    if platform == "macos":
        return ".pkg"
    return ".zip" if delivery(platform, arch) == "portable" else ".msi"


def formats_for_target(platform: str, arch: str) -> tuple[str, ...]:
    """Return the supported upload formats for one native target."""
    require(platform in FORMATS, f"Unsupported platform: {platform}")
    require(arch in ARCHES, "Unsupported architecture")
    if platform == "windows" and arch == "aarch64":
        return ("zip",)
    return FORMATS[platform]


def names(tag: str, platform: str, arch: str) -> set[str]:
    """Return the current package names for one native target."""
    week(tag)
    return {
        f"Velocetty-{tag}-{platform}-{arch}.{extension}"
        for extension in formats_for_target(platform, arch)
    }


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
