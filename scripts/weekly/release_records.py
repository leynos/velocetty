"""Model weekly release records and verify their ownership and assets."""

import re
from collections.abc import Iterable, Mapping
from dataclasses import dataclass

from weekly_targets import (
    ARCHES,
    FORMATS,
    expected_packages,
    legacy_expected_packages,
    names,
    require,
    week,
)


@dataclass(frozen=True)
class Package:
    """One package receipt recorded by a trusted native job after smoke checks.

    Attributes
    ----------
    name, platform, arch, commit, checksum : str
        Package filename, target identity, source commit and content digest.
    smoke : bool
        Whether native smoke qualification passed.
    """

    name: str
    platform: str
    arch: str
    commit: str
    checksum: str
    smoke: bool


def check_package(item: Package, tag: str, sha: str, hashes: dict[str, str]) -> None:
    """Validate one package receipt against its target, commit and digest.

    Parameters
    ----------
    item : Package
        Receipt produced by the native qualification job.
    tag : str
        Weekly release tag whose package name is expected.
    sha : str
        Commit selected for this weekly release.
    hashes : dict[str, str]
        Observed package filename to content digest mapping.

    Raises
    ------
    ValueError
        If identity, smoke status, presence or digest does not match.
    """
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
    """Build a nine-package digest map after every receipt is verified.

    Parameters
    ----------
    packages : list[Package]
        Native receipts for the current weekly matrix.
    hashes : dict[str, str]
        Observed package filename to content digest mapping.
    tag : str
        Exact weekly tag for a Monday.
    sha : str
        Forty-character lowercase commit identifier.

    Returns
    -------
    dict[str, str]
        Verified package filename to digest mapping.

    Raises
    ------
    ValueError
        If the tag, commit, receipts, or exact package matrix is invalid.
    """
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
class ReleaseOwnership:
    """Ownership markers used to distinguish automated from manual releases.

    Attributes
    ----------
    automated : bool
        Whether the workflow created the release.
    marker_present : bool
        Whether the release has the workflow ownership marker.
    prerelease : bool
        Whether GitHub marks the release as a prerelease.
    """

    automated: bool
    marker_present: bool
    prerelease: bool


@dataclass(frozen=True)
class WeeklyRelease:
    """Immutable release snapshot that preserves duplicates and partial uploads.

    Attributes
    ----------
    identity : int
        Stable release identifier from the release service.
    tag, commit : str
        Release tag and target commit.
    published : bool
        Whether the release is published rather than a draft.
    ownership : ReleaseOwnership
        Automation markers used by :func:`owned` and :func:`managed`.
    assets : tuple[tuple[str, str], ...]
        Asset filenames and digests, retaining duplicate filenames.
    """

    identity: int
    tag: str
    commit: str
    published: bool
    ownership: ReleaseOwnership
    assets: tuple[tuple[str, str], ...]


def owned(release: WeeklyRelease) -> bool:
    """Check ownership markers without asserting publication or completeness.

    Parameters
    ----------
    release : WeeklyRelease
        Release snapshot to inspect.

    Returns
    -------
    bool
        True only when automation, marker and prerelease facts all hold.
    """
    facts = release.ownership
    return facts.automated and facts.marker_present and facts.prerelease


def managed(release: WeeklyRelease) -> bool:
    """Recognize published, owned weekly releases without checking their assets.

    Parameters
    ----------
    release : WeeklyRelease
        Release snapshot to inspect.

    Returns
    -------
    bool
        True for an owned published release with an exact Monday tag.
    """
    if not release.published or not owned(release):
        return False
    try:
        week(release.tag)
    except ValueError:
        return False
    return True


def validate_owner(release: WeeklyRelease, sha: str) -> None:
    """Require an owned release to target the requested commit.

    Parameters
    ----------
    release : WeeklyRelease
        Release snapshot whose ownership and tag must be valid.
    sha : str
        Expected target commit.

    Raises
    ------
    ValueError
        If the tag is invalid, ownership is absent, or the commit differs.
    """
    week(release.tag)
    require(owned(release), f"Unmanaged release: {release.tag}")
    require(release.commit == sha, f"Different weekly commit: {release.tag}")


def verify_assets(release: WeeklyRelease, expected: dict[str, str]) -> None:
    """Match uploaded assets to expected digests, including duplicate detection.

    Parameters
    ----------
    release : WeeklyRelease
        Snapshot containing remote asset names and digests.
    expected : dict[str, str]
        Expected asset filename to digest mapping.

    Raises
    ------
    ValueError
        If an asset is missing, extra, changed, or duplicated.
    """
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
    """Check asset matrix and digest shape, not ownership or checksum contents.

    Parameters
    ----------
    release : WeeklyRelease
        Snapshot whose uploaded assets are examined.

    Returns
    -------
    bool
        True for an exact current or legacy matrix with lowercase SHA-256 digests.

    Raises
    ------
    ValueError
        If the release tag is invalid while its expected matrix is calculated.
    """
    current = expected_packages(release.tag) | {"SHA256SUMS"}
    legacy = legacy_expected_packages(release.tag) | {"SHA256SUMS"}
    valid = {
        name for name, digest in release.assets if re.fullmatch("[0-9a-f]{64}", digest)
    }
    return len(release.assets) == len(valid) and valid in (current, legacy)


@dataclass(frozen=True)
class ChecksumManifest:
    """Parsed checksum-file entries and the checksum file's own digest.

    Attributes
    ----------
    entries : Mapping[str, str]
        Package filename to digest entries parsed from ``SHA256SUMS``.
    digest : str
        Digest of the original checksum-file bytes.
    """

    entries: Mapping[str, str]
    digest: str


def verify_complete(release: WeeklyRelease, sums: ChecksumManifest) -> None:
    """Verify both the complete matrix and its published checksum manifest.

    Parameters
    ----------
    release : WeeklyRelease
        Snapshot containing all package assets and the checksum-file asset.
    sums : ChecksumManifest
        Parsed checksum-file entries and digest of the original file.

    Raises
    ------
    ValueError
        If assets are incomplete or the checksum entries or file digest differ.
    """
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


def managed_weeks(releases: Iterable[WeeklyRelease]) -> dict[str, WeeklyRelease]:
    """Index identical managed releases by tag and reject conflicting duplicates.

    Parameters
    ----------
    releases : Iterable[WeeklyRelease]
        Release snapshots to filter and coalesce.

    Returns
    -------
    dict[str, WeeklyRelease]
        One managed release per tag.

    Raises
    ------
    ValueError
        If snapshots with one tag describe different releases.
    """
    by_tag = {}
    for release in releases:
        if not managed(release):
            continue
        if by_tag.setdefault(release.tag, release) != release:
            raise ValueError(f"Ambiguous weekly: {release.tag}")
    return by_tag


def retention(
    releases: Iterable[WeeklyRelease], verified_tag: str | None
) -> list[WeeklyRelease]:
    """Select old complete managed weeks only after the newest week is verified.

    Parameters
    ----------
    releases : Iterable[WeeklyRelease]
        Release snapshots considered for retention.
    verified_tag : str or None
        Tag whose successful publication permits pruning; None disables pruning.

    Returns
    -------
    list[WeeklyRelease]
        Complete managed releases after the six newest eligible weeks.

    Raises
    ------
    ValueError
        If repeated managed snapshots for a tag conflict.
    """
    if verified_tag is None:
        return []
    by_tag = managed_weeks(releases)
    if max(by_tag, default=None) != verified_tag:
        return []
    ordered = [
        by_tag[tag] for tag in sorted(by_tag, reverse=True) if complete(by_tag[tag])
    ]
    if not ordered or ordered[0].tag != verified_tag:
        return []
    return ordered[6:]
