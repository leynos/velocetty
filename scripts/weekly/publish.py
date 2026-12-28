"""Coordinate weekly publication from verified job artifacts through the release API.

The workflow runs cleanup separately. Only the CLI reads GitHub environment values.
"""

import os
import sys
from collections.abc import Callable
from dataclasses import dataclass
from enum import Enum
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
from release_api import Build, Github, ReleaseApi, ReleaseReader, release_notes


class PublicationState(Enum):
    DRAFT_CREATED = "draft created"
    UPLOAD_VERIFIED = "upload verified"
    RELEASE_PUBLISHED = "release published"
    MOVED_TAG_REFUSED = "publication refused (moved tag)"
    DRAFT_RESTORED = "draft restored"


Reporter = Callable[[str], None]


@dataclass(frozen=True)
class PublicationContext:
    build: Build
    notify: Reporter | None = None


def report(message: str, summary: Path | None) -> None:
    """Write publication state to stderr and an optional Actions summary."""
    print(message, file=sys.stderr)
    if summary:
        with summary.open("a", encoding="utf-8") as stream:
            print("    " + message, file=stream)


def report_transition(
    notify: Reporter | None, state: PublicationState, release: WeeklyRelease
) -> None:
    if notify is None:
        return
    notify(
        f"{release.tag}: {state.value}; release {release.identity}; "
        f"commit {release.commit}"
    )


def require_current_tag(
    api: ReleaseApi,
    release: WeeklyRelease,
    context: PublicationContext,
    *,
    require_tag: bool,
) -> None:
    if require_tag and not api.tag_exists(release.tag):
        return
    if api.target(release.tag) != context.build.sha:
        report_transition(context.notify, PublicationState.MOVED_TAG_REFUSED, release)
        raise ValueError(f"Moved weekly tag: {release.tag}")


def find(api: ReleaseReader, tag: str) -> WeeklyRelease | None:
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


def ensure_draft(
    api: ReleaseApi,
    tag: str,
    context: PublicationContext,
) -> WeeklyRelease:
    """Create only a missing draft. An existing published release is a read-only retry."""
    existing = find(api, tag)
    created = existing is None
    if existing is None:
        create_draft(api, tag, context.build)
        existing = find(api, tag)
    if existing is None:
        raise ValueError(f"Missing draft: {tag}")
    validate_owner(existing, context.build.sha)
    if created:
        report_transition(context.notify, PublicationState.DRAFT_CREATED, existing)
    if not existing.published:
        require_current_tag(api, existing, context, require_tag=True)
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


def restore_published_release(
    api: ReleaseApi,
    original: WeeklyRelease,
    context: PublicationContext,
) -> None:
    """Return only the release published in this attempt to draft state."""
    current = read_original(api, original, "Cannot safely restore changed release")
    if not current.published:
        return

    api.restore_draft(original.identity)
    restored = read_original(api, original, "Draft restoration changed release")
    require(not restored.published, f"Draft restoration not confirmed: {original.tag}")
    report_transition(context.notify, PublicationState.DRAFT_RESTORED, restored)


def publish_draft(
    api: ReleaseApi,
    existing: WeeklyRelease,
    upload: Upload,
    context: PublicationContext,
):
    """Recheck the uploaded draft and its tag before making it visible."""
    tag = existing.tag
    with TemporaryDirectory() as folder:
        sums = Path(folder) / "SHA256SUMS"
        sums.write_bytes(upload.sums)
        api.upload(tag, (*upload.files, sums))
    staged = checked_release(api, existing, upload.expected)
    require(not staged.published, f"Draft changed: {tag}")
    report_transition(context.notify, PublicationState.UPLOAD_VERIFIED, staged)
    require_current_tag(api, staged, context, require_tag=True)
    api.publish(tag)


def publish(
    api: ReleaseApi,
    root: Path,
    tag: str,
    context: PublicationContext,
):
    """Validate the complete weekly matrix before allowing any remote mutation."""
    upload = upload_set(root, tag, context.build.sha)
    existing = ensure_draft(api, tag, context)
    if not existing.published:
        publish_draft(api, existing, upload, context)
    final = checked_release(api, existing, upload.expected)
    if not existing.published and final.published:
        report_transition(context.notify, PublicationState.RELEASE_PUBLISHED, final)
    if api.target(tag) != context.build.sha:
        report_transition(context.notify, PublicationState.MOVED_TAG_REFUSED, final)
        if not existing.published:
            restore_published_release(api, existing, context)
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
    output = os.environ.get("GITHUB_STEP_SUMMARY")
    summary = Path(output) if output else None
    publish(
        client,
        Path("artifacts"),
        selected,
        PublicationContext(build, lambda message: report(message, summary)),
    )
