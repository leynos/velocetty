"""Reconfirm weekly ownership, evidence and tag targets before each removal."""

import sys
from itertools import chain
from pathlib import Path

from policy import ReleaseRecord, complete, managed, require, retention, verify_complete
from release_api import ReleaseApi


def report(message: str, summary: Path | None):
    """Mirror decisions to the job log and optional step summary."""
    print(message, file=sys.stderr)
    if summary:
        with summary.open("a", encoding="utf-8") as stream:
            print("    " + message, file=stream)


def confirmed_pages(api: ReleaseApi, tag: str):
    """Cleanup-only dispatch must independently confirm the selected published week."""
    pages = api.pages()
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
    require(api.target(tag) == latest.target, f"Moved weekly tag: {tag}")
    return pages


def remove(api: ReleaseApi, old: ReleaseRecord, latest: str, summary: Path | None):
    """Recalculate eligibility to protect against concurrent edits and stale snapshots."""
    pages = confirmed_pages(api, latest)
    matches = [r for r in chain.from_iterable(pages) if r.tag == old.tag]
    require(matches == [old], f"Candidate changed: {old.tag}")
    require(old in retention(pages, latest), f"Retention changed: {old.tag}")
    require(api.target(old.tag) == old.target, f"Moved weekly tag: {old.tag}")
    # A release can disappear before its tag. Preserve evidence for a
    # maintainer even when the runner is interrupted between these writes.
    report(f"{old.tag}: deleting release {old.identity} at {old.target}", summary)
    api.delete(old.tag)
    require(not api.tag_exists(old.tag), f"Check orphaned weekly tag: {old.tag}")


def preservation_reason(release: ReleaseRecord, latest: str) -> str:
    if not managed(release):
        return "skipped (unmanaged or draft)"
    if not complete(release):
        return "skipped (incomplete)"
    if release.tag > latest:
        return "kept (newer than selected week)"
    return "kept (protected by retention)"


def cleanup(api: ReleaseApi, tag: str, summary: Path | None = None):
    """Only remove older managed releases after six complete successes remain."""
    pages = confirmed_pages(api, tag)
    candidates = retention(pages, tag)
    for release in chain.from_iterable(pages):
        if release not in candidates:
            report(f"{release.tag}: {preservation_reason(release, tag)}", summary)
    for old in candidates:
        remove(api, old, tag, summary)
        report(f"{old.tag}: removed (older than six complete weeklies)", summary)
