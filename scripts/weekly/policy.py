"""Verify the complete weekly package set and select managed retention candidates."""

import re
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import date, timedelta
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


@dataclass(frozen=True)
class RunnerFacts:
    """Independent claims required to permit an installer trial."""

    actions: bool
    hosted: bool
    runner_os: str
    install_trial_enabled: bool
    ci: bool
    run_identity_present: bool
    host_system: str
    uid: int | None


def hosted_runner_policy(system: str, facts: RunnerFacts) -> None:
    """Reject a mismatched host, incomplete job identity or privileged Linux run."""
    require(system in HOST_SYSTEMS, f"Unsupported installer platform: {system}")
    require(facts.host_system == HOST_SYSTEMS[system], "Wrong host operating system")
    require(facts.actions, "Requires GitHub Actions")
    require(facts.hosted, "Requires a disposable GitHub-hosted VM")
    require(facts.runner_os == RUNNER_SYSTEMS[system], "Wrong operating system")
    require(facts.install_trial_enabled, "Installer trial not enabled")
    require(facts.ci, "Requires a CI runner")
    require(facts.run_identity_present, "Missing hosted-runner identity")
    if system == "linux":
        require(
            facts.uid is not None and facts.uid != 0,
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
) -> dict[str, str]:
    """Return digests only for an exact set of nine verified receipts."""
    require(re.fullmatch("[0-9a-f]{40}", sha), "Invalid commit")
    missing = expected_packages(tag)
    extra = hashes.keys() - missing
    require(not extra, f"Unexpected packages: {sorted(extra)}")
    verified = {}
    for item in packages:
        require(item.name in missing, f"Unexpected or duplicate package: {item.name}")
        check_package(item, tag, sha, hashes)
        missing.remove(item.name)
        verified[item.name] = item.checksum
    require(not missing, f"Incomplete weekly matrix: {sorted(missing)}")
    return verified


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


@dataclass(frozen=True)
class ChecksumManifest:
    """Retain the original asset digest alongside its parsed entries."""

    entries: Mapping[str, str]
    digest: str


def verify_complete(release: WeeklyRelease, sums: ChecksumManifest):
    """Match the published checksum file to all uploaded asset digests."""
    require(complete(release), f"Incomplete weekly: {release.tag}")
    assets = dict(release.assets)
    expected = {name: digest for name, digest in release.assets if name != "SHA256SUMS"}
    require(len(sums.entries) == len(expected), f"Invalid SHA256SUMS: {release.tag}")
    require(
        sums.entries == expected,
        f"SHA256SUMS differs from remote assets: {release.tag}",
    )
    require(
        assets["SHA256SUMS"] == sums.digest,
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
