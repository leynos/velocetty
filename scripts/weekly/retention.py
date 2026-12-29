"""Reconfirm weekly ownership, evidence and tag targets before each removal."""

import sys
from collections.abc import Callable
from dataclasses import dataclass

from policy import (
    WeeklyRelease,
    complete,
    managed,
    require,
    retention,
    verify_complete,
    week,
)
from publication_events import Reporter
from release_ports import ReleaseApi, ReleaseReader


@dataclass(frozen=True)
class VerifiedReleases:
    """A checked retention snapshot, e.g. ``verified_releases(api, tag)``.

    Attributes
    ----------
    tag : str
        Selected, published week.
    releases : tuple[WeeklyRelease, ...]
        Full release listing, including unmanaged and incomplete entries.
    """

    tag: str
    releases: tuple[WeeklyRelease, ...]


def verified_releases(api: ReleaseReader, tag: str) -> VerifiedReleases:
    """Cleanup-only dispatch must independently confirm the selected published week.

    Parameters
    ----------
    api : ReleaseReader
        Release service for this operation.
    tag : str
        Exact weekly tag.

    Returns
    -------
    VerifiedReleases
        Full snapshot after checking the selected week and every complete
        managed release against its manifest and tag.

    Raises
    ------
    ValueError
        The publication, manifests or tags cannot be verified.
    ReleaseTransportError, TagLookupUnavailable
        A release request failed or could not be completed.
    """
    releases = tuple(api.releases())
    matches = [r for r in releases if r.tag == tag]
    require(
        len(matches) == 1 and managed(matches[0]), f"Publication not confirmed: {tag}"
    )
    # Always verify the selected release, so an incomplete manifest fails.
    counted = {matches[0]}
    counted.update(item for item in releases if managed(item) and complete(item))
    for item in sorted(counted, key=lambda release: release.tag):
        verify_complete(item, api.checksum_manifest(item.identity))
        require(api.target(item.tag) == item.commit, f"Moved weekly tag: {item.tag}")
    return VerifiedReleases(tag, releases)


def remove(
    api: ReleaseApi, old: WeeklyRelease, latest: str, notify: Callable[[str], None]
) -> None:
    """Recheck eligibility to reduce stale-snapshot risk.

    The weekly-publication concurrency group serializes workflow runs.
    A re-read cannot prevent a concurrent external edit.

    Parameters
    ----------
    api : ReleaseApi
        Release service for this operation.
    old : WeeklyRelease
        Previously verified deletion candidate.
    latest : str
        Newest week authorized for this cleanup.
    notify : Callable[[str], None]
        Receives the audit message when configured.

    Raises
    ------
    ValueError
        Eligibility changed or the deleted tag remains.
    """
    releases = verified_releases(api, latest).releases
    matches = [r for r in releases if r.tag == old.tag]
    require(matches == [old], f"Candidate changed: {old.tag}")
    require(old in retention(releases, latest), f"Retention changed: {old.tag}")
    require(api.target(old.tag) == old.commit, f"Moved weekly tag: {old.tag}")
    # A release can disappear before its tag. Preserve evidence for a
    # maintainer even when the runner is interrupted between these writes.
    notify(f"{old.tag}: deleting release {old.identity} at {old.commit}")
    api.delete(old.tag)
    require(not api.tag_exists(old.tag), f"Check orphaned weekly tag: {old.tag}")


def preservation_reason(release: WeeklyRelease, latest: str) -> str:
    """Explain why a release remains outside the deletion set.

    Parameters
    ----------
    release : WeeklyRelease
        Release snapshot under consideration.
    latest : str
        Newest week authorized for this cleanup.

    Returns
    -------
    str
        Reason to preserve the release.
    """
    if not managed(release):
        return "skipped (unmanaged or draft)"
    if not complete(release):
        return "skipped (incomplete)"
    if release.tag > latest:
        return "kept (newer than selected week)"
    return "kept (protected by retention)"


def cleanup(
    api: ReleaseApi, snapshot: VerifiedReleases, notify: Callable[[str], None]
) -> list[str]:
    """Emit decisions before writes so interrupted runs leave an audit trail.

    Parameters
    ----------
    api : ReleaseApi
        Release service for this operation.
    snapshot : VerifiedReleases
        Verified release set for the retention decision.
    notify : Callable[[str], None]
        Receives the audit message when configured.

    Returns
    -------
    list[str]
        Decisions in notification order.

    Raises
    ------
    ValueError
        A candidate changed before deletion.
    """
    decisions = []

    def record(message: str) -> None:
        decisions.append(message)
        notify(message)

    candidates = retention(snapshot.releases, snapshot.tag)
    for release in snapshot.releases:
        if release not in candidates:
            record(f"{release.tag}: {preservation_reason(release, snapshot.tag)}")
    for old in candidates:
        remove(api, old, snapshot.tag, record)
        record(f"{old.tag}: removed (older than six complete weeklies)")
    return decisions


def run_cleanup(api: ReleaseApi, tag: str, notify: Reporter) -> list[str]:
    """Connect the read-only preflight and removal command to the CLI reporter.

    Parameters
    ----------
    api : ReleaseApi
        Release service for this operation.
    tag : str
        Exact weekly tag.
    notify : Reporter
        Receives the audit messages.

    Returns
    -------
    list[str]
        Audit messages emitted during cleanup.

    Raises
    ------
    ValueError
        The selected week or its release evidence is invalid.
    """
    week(tag)
    snapshot = verified_releases(api, tag)
    return cleanup(api, snapshot, notify)


if __name__ == "__main__":
    from release_cli import prune_week

    prune_week(sys.argv[1:])
