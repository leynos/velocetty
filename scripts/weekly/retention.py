"""Reconfirm weekly ownership, evidence and tag targets before each removal."""

import os
import sys
from collections.abc import Callable
from dataclasses import dataclass
from itertools import chain
from pathlib import Path

from policy import (
    WeeklyRelease,
    complete,
    managed,
    require,
    retention,
    verify_complete,
    week,
)
from release_api import Github, ReleaseApi, ReleaseReader


def report(message: str, summary: Path | None):
    """Mirror decisions to the job log and optional step summary."""
    print(message, file=sys.stderr)
    if summary:
        with summary.open("a", encoding="utf-8") as stream:
            print("    " + message, file=stream)


@dataclass(frozen=True)
class VerifiedReleases:
    tag: str
    pages: tuple[tuple[WeeklyRelease, ...], ...]


def verified_releases(api: ReleaseReader, tag: str) -> VerifiedReleases:
    """Cleanup-only dispatch must independently confirm the selected published week."""
    pages = tuple(tuple(page) for page in api.pages())
    matches = [r for r in chain.from_iterable(pages) if r.tag == tag]
    require(
        len(matches) == 1 and managed(matches[0]), f"Publication not confirmed: {tag}"
    )
    latest = matches[0]
    verify_complete(latest, api.checksum_manifest(latest.identity))
    verified = {latest}
    for release in chain.from_iterable(pages):
        if release in verified:
            continue
        if not managed(release) or not complete(release):
            continue
        verify_complete(release, api.checksum_manifest(release.identity))
        verified.add(release)
    require(api.target(tag) == latest.commit, f"Moved weekly tag: {tag}")
    return VerifiedReleases(tag, pages)


def remove(
    api: ReleaseApi, old: WeeklyRelease, latest: str, notify: Callable[[str], None]
):
    """Recheck eligibility to reduce stale-snapshot risk.

    The weekly-publication concurrency group serializes workflow runs.
    A re-read cannot prevent a concurrent external edit.
    """
    pages = verified_releases(api, latest).pages
    matches = [r for r in chain.from_iterable(pages) if r.tag == old.tag]
    require(matches == [old], f"Candidate changed: {old.tag}")
    require(old in retention(pages, latest), f"Retention changed: {old.tag}")
    require(api.target(old.tag) == old.commit, f"Moved weekly tag: {old.tag}")
    # A release can disappear before its tag. Preserve evidence for a
    # maintainer even when the runner is interrupted between these writes.
    notify(f"{old.tag}: deleting release {old.identity} at {old.commit}")
    api.delete(old.tag)
    require(not api.tag_exists(old.tag), f"Check orphaned weekly tag: {old.tag}")


def preservation_reason(release: WeeklyRelease, latest: str) -> str:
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
    """Emit decisions before writes so interrupted runs leave an audit trail."""
    decisions = []

    def record(message: str) -> None:
        decisions.append(message)
        notify(message)

    candidates = retention(snapshot.pages, snapshot.tag)
    for release in chain.from_iterable(snapshot.pages):
        if release not in candidates:
            record(f"{release.tag}: {preservation_reason(release, snapshot.tag)}")
    for old in candidates:
        remove(api, old, snapshot.tag, record)
        record(f"{old.tag}: removed (older than six complete weeklies)")
    return decisions


def run_cleanup(api: ReleaseApi, tag: str, summary: Path | None = None):
    """Connect the read-only preflight and removal command to the CLI reporter."""
    week(tag)
    snapshot = verified_releases(api, tag)
    return cleanup(api, snapshot, lambda message: report(message, summary))


if __name__ == "__main__":
    (selected,) = sys.argv[1:]
    output = os.environ.get("GITHUB_STEP_SUMMARY")
    run_cleanup(Github(), selected, Path(output) if output else None)
