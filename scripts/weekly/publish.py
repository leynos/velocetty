"""Coordinate weekly publication from verified job artifacts through the release API.

The workflow runs cleanup separately. Only the CLI reads GitHub environment values.
"""

import os
import sys
from pathlib import Path
from tempfile import TemporaryDirectory

from artifacts import Upload, upload_set
from policy import (
    WeeklyRelease,
    managed,
    require,
    validate_owner,
    verify_assets,
    week,
)
from release_api import Build, Github, ReleaseApi, release_notes


def find(api: ReleaseApi, tag: str) -> WeeklyRelease | None:
    """Reject ambiguous ownership across pages, including duplicate drafts."""
    matches = [r for page in api.pages() for r in page if r.tag == tag]
    require(len(matches) <= 1, f"Multiple releases share the tag: {tag}")
    return next(iter(matches), None)


def create_draft(api: ReleaseApi, tag: str, build: Build):
    """Check for a conflicting tag immediately before draft creation.

    The check reduces stale reads. The workflow's weekly-publication
    concurrency group serializes writes across runs.
    """
    require(not api.tag_exists(tag), f"Tag already exists: {tag}")
    api.create_draft(tag, build.sha, release_notes(tag, build))


def ensure_draft(api: ReleaseApi, tag: str, build: Build) -> WeeklyRelease:
    """Create only a missing draft. An existing published release is a read-only retry."""
    existing = find(api, tag)
    if existing is None:
        create_draft(api, tag, build)
        existing = find(api, tag)
    if existing is None:
        raise ValueError(f"Missing draft: {tag}")
    validate_owner(existing, build.sha)
    if not existing.published and api.tag_exists(tag):
        require(api.target(tag) == build.sha, f"Moved weekly tag: {tag}")
    return existing


def read_original(
    api: ReleaseApi, original: WeeklyRelease, reason: str
) -> WeeklyRelease:
    """Check identity and ownership again after a possible remote change."""
    current = find(api, original.tag)
    if current is None or current.identity != original.identity:
        raise ValueError(f"{reason}: {original.tag}")
    validate_owner(current, original.commit)
    return current


def checked_release(
    api: ReleaseApi, original: WeeklyRelease, expected: dict[str, str]
) -> WeeklyRelease:
    """A replaced draft or mismatched remote upload must not become visible."""
    current = read_original(api, original, "Release changed")
    verify_assets(current, expected)
    return current


def restore_published_release(api: ReleaseApi, original: WeeklyRelease) -> None:
    """Return only the release published in this attempt to draft state."""
    current = read_original(api, original, "Cannot safely restore changed release")
    if not current.published:
        return

    api.restore_draft(original.identity)
    restored = read_original(api, original, "Draft restoration changed release")
    require(not restored.published, f"Draft restoration not confirmed: {original.tag}")


def publish_draft(
    api: ReleaseApi, existing: WeeklyRelease, upload: Upload, build: Build
):
    """Recheck the uploaded draft and its tag before making it visible."""
    tag = existing.tag
    with TemporaryDirectory() as folder:
        sums = Path(folder) / "SHA256SUMS"
        sums.write_bytes(upload.sums)
        api.upload(tag, (*upload.files, sums))
    staged = checked_release(api, existing, upload.expected)
    require(not staged.published, f"Draft changed: {tag}")
    if api.tag_exists(tag):
        require(api.target(tag) == build.sha, f"Moved weekly tag: {tag}")
    api.publish(tag)


def publish(api: ReleaseApi, root: Path, tag: str, build: Build):
    """Validate the complete weekly matrix before allowing any remote mutation."""
    upload = upload_set(root, tag, build.sha)
    existing = ensure_draft(api, tag, build)
    if not existing.published:
        publish_draft(api, existing, upload, build)
    final = checked_release(api, existing, upload.expected)
    if api.target(tag) != build.sha:
        if not existing.published:
            restore_published_release(api, existing)
        raise ValueError(f"Moved weekly tag: {tag}")
    require(managed(final), f"Publication not confirmed: {tag}")


if __name__ == "__main__":
    (selected,) = sys.argv[1:]
    week(selected)
    client = Github()
    build = Build(
        *(
            os.environ["GITHUB_" + key]
            for key in ("REPOSITORY", "SERVER_URL", "RUN_ID", "SHA")
        )
    )
    publish(client, Path("artifacts"), selected, build)
