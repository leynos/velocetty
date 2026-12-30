"""Coordinate weekly publication from verified job artifacts through the release API.

The workflow runs cleanup separately. Only the CLI reads GitHub environment values.
"""

from policy import (
    WeeklyRelease,
    managed,
    require,
    validate_owner,
    verify_assets,
)
from publication_events import (
    PublicationContext,
    PublicationState,
    report_transition,
    tag_failure_state,
)
from release_ports import (
    Build,
    MissingTagError,
    MovedTagError,
    ReleaseApi,
    ReleaseReader,
    TagLookupUnavailable,
    Upload,
)


def require_tag_target(
    api: ReleaseReader, release: WeeklyRelease, context: PublicationContext
) -> None:
    """Require the build SHA and distinguish absence from an inconclusive read.

    Parameters
    ----------
    api : ReleaseReader
        Release service for this operation.
    release : WeeklyRelease
        Release snapshot under consideration.
    context : PublicationContext
        Expected build and optional transition reporter.

    Raises
    ------
    MissingTagError, MovedTagError, TagLookupUnavailable
        The exact tag does not establish the expected build.
    """
    if api.target(release.tag) != context.build.sha:
        raise MovedTagError(f"Moved weekly tag: {release.tag}")


def check_tag_if_present(
    api: ReleaseReader, release: WeeklyRelease, context: PublicationContext
) -> None:
    """A draft can lack a tag until publication. Check any existing tag immediately.

    Parameters
    ----------
    api : ReleaseReader
        Release service for this operation.
    release : WeeklyRelease
        Release snapshot under consideration.
    context : PublicationContext
        Expected build and optional transition reporter.

    Raises
    ------
    MovedTagError, MissingTagError, TagLookupUnavailable
        An observed tag conflicts with the build or cannot be confirmed.
    """
    if api.tag_exists(release.tag):
        require_tag_target(api, release, context)


def find(api: ReleaseReader, tag: str) -> WeeklyRelease | None:
    """Reject ambiguous ownership across releases, including duplicate drafts.

    Parameters
    ----------
    api : ReleaseReader
        Release service for this operation.
    tag : str
        Exact weekly tag.

    Returns
    -------
    WeeklyRelease | None
        Unique release, or None when absent.

    Raises
    ------
    ValueError
        Several releases share the tag.
    ReleaseTransportError
        A release request failed or could not be completed.
    """
    matches = [r for r in api.releases() if r.tag == tag]
    require(len(matches) <= 1, f"Multiple releases share the tag: {tag}")
    return next(iter(matches), None)


def create_draft(api: ReleaseApi, tag: str, build: Build) -> None:
    """Check for a conflicting tag immediately before draft creation.

    The check reduces stale reads. The workflow's weekly-publication
    concurrency group serializes writes across runs.

    Parameters
    ----------
    api : ReleaseApi
        Release service for this operation.
    tag : str
        Exact weekly tag.
    build : Build
        Workflow identity and expected commit.

    Raises
    ------
    ValueError
        A tag already exists.
    TagLookupUnavailable
        The tag lookup failed.
    ReleaseTransportError
        A release request failed.
    """
    require(not api.tag_exists(tag), f"Tag already exists: {tag}")
    api.create_draft(tag, build)


def ensure_draft(
    api: ReleaseApi,
    tag: str,
    context: PublicationContext,
) -> tuple[WeeklyRelease, bool]:
    """Create only a missing draft. An existing published release is a read-only retry.

    Parameters
    ----------
    api : ReleaseApi
        Release service for this operation.
    tag : str
        Exact weekly tag.
    context : PublicationContext
        Expected build and optional transition reporter.

    Returns
    -------
    tuple[WeeklyRelease, bool]
        Validated release and whether this call created it.

    Raises
    ------
    ValueError
        The draft is absent, ambiguous or belongs to another build.
    TagLookupUnavailable
        The tag lookup failed.
    ReleaseTransportError
        A release request failed.
    """
    existing = find(api, tag)
    created = existing is None
    if existing is None:
        create_draft(api, tag, context.build)
        existing = find(api, tag)
    if existing is None:
        raise ValueError(f"Missing draft: {tag}")
    validate_owner(existing, context.build.sha)
    return existing, created


def read_original(
    api: ReleaseReader, original: WeeklyRelease, reason: str
) -> WeeklyRelease:
    """Check identity and ownership again after a possible remote change.

    Parameters
    ----------
    api : ReleaseReader
        Release service for this operation.
    original : WeeklyRelease
        Snapshot whose identity must be preserved.
    reason : str
        Diagnostic for a missing or replaced release.

    Returns
    -------
    WeeklyRelease
        Fresh snapshot of the original release.

    Raises
    ------
    ValueError
        The original release disappeared or changed identity.
    ReleaseTransportError
        A release request failed.
    """
    current = find(api, original.tag)
    if current is None or current.identity != original.identity:
        raise ValueError(f"{reason}: {original.tag}")
    validate_owner(current, original.commit)
    return current


def checked_release(
    api: ReleaseReader, original: WeeklyRelease, expected: dict[str, str]
) -> WeeklyRelease:
    """A replaced draft or mismatched remote upload must not become visible.

    Parameters
    ----------
    api : ReleaseReader
        Release service for this operation.
    original : WeeklyRelease
        Snapshot whose identity must be preserved.
    expected : dict[str, str]
        Expected digests keyed by asset name.

    Returns
    -------
    WeeklyRelease
        Snapshot with the expected remote assets.

    Raises
    ------
    ValueError
        The release changed or the digests differ.
    ReleaseTransportError
        A release request failed.
    """
    current = read_original(api, original, "Release changed")
    verify_assets(current, expected)
    return current


def restore_published_release(
    api: ReleaseApi,
    original: WeeklyRelease | None,
) -> WeeklyRelease | None:
    """Return only the release published in this attempt to draft state.

    Parameters
    ----------
    api : ReleaseApi
        Release service for this operation.
    original : WeeklyRelease | None
        Newly published snapshot, or None for a read-only retry.

    Returns
    -------
    WeeklyRelease | None
        Restored draft, or None if already unpublished.

    Raises
    ------
    ValueError
        The release changed or restoration cannot be confirmed.
    ReleaseTransportError
        A release request failed.
    """
    if original is None:
        return None
    current = read_original(api, original, "Cannot safely restore changed release")
    if not current.published:
        return

    require(
        current == original, f"Cannot safely restore changed assets: {original.tag}"
    )
    api.restore_draft(original.identity)
    restored = read_original(api, original, "Draft restoration changed release")
    require(not restored.published, f"Draft restoration not confirmed: {original.tag}")
    return restored


def stage_upload(
    api: ReleaseApi, existing: WeeklyRelease, upload: Upload
) -> WeeklyRelease:
    """Check the uploaded draft before making it visible.

    Parameters
    ----------
    api : ReleaseApi
        Release service for this operation.
    existing : WeeklyRelease
        Validated draft awaiting upload.
    upload : Upload
        Verified package names and original checksum bytes.

    Returns
    -------
    WeeklyRelease
        Verified draft after upload.

    Raises
    ------
    ValueError
        The upload changed identity, digests or draft status.
    ReleaseTransportError
        A release request failed.
    """
    api.upload(existing.tag, upload)
    staged = checked_release(api, existing, upload.expected)
    require(not staged.published, f"Draft changed: {existing.tag}")
    return staged


def _verify_publication(
    api: ReleaseApi,
    original: WeeklyRelease,
    upload: Upload,
    context: PublicationContext,
) -> WeeklyRelease:
    """Read the current release and verify its assets before accepting it."""
    current = read_original(api, original, "Release changed")
    validate_owner(current, context.build.sha)
    try:
        verify_assets(current, upload.expected)
    except ValueError:
        # An upload can change between staging and publication. Recover
        # only our own transition and recheck the observed snapshot first.
        if not original.published and current.published:
            restored = restore_published_release(api, current)
            if restored is not None:
                report_transition(
                    context.notify, PublicationState.DRAFT_RESTORED, restored
                )
        raise
    return current


def _publish_draft(
    api: ReleaseApi, draft: WeeklyRelease, upload: Upload, context: PublicationContext
) -> None:
    """Only an unpublished draft can reach either write."""
    check_tag_if_present(api, draft, context)
    staged = stage_upload(api, draft, upload)
    report_transition(context.notify, PublicationState.UPLOAD_VERIFIED, staged)
    check_tag_if_present(api, staged, context)
    api.publish(draft.tag)


def publish(
    api: ReleaseApi, upload: Upload, tag: str, context: PublicationContext
) -> None:
    """Coordinate one validated publication under the workflow concurrency group.

    Parameters
    ----------
    api : ReleaseApi
        Release service for this operation.
    upload : Upload
        Verified package names and original checksum bytes.
    tag : str
        Exact weekly tag.
    context : PublicationContext
        Expected build and optional transition reporter.

    Raises
    ------
    ValueError, TagLookupUnavailable
        Release evidence conflicts or the final tag cannot be confirmed.
    ReleaseTransportError
        A release request failed.
    """
    existing, created = ensure_draft(api, tag, context)
    if created:
        report_transition(context.notify, PublicationState.DRAFT_CREATED, existing)
    current = existing
    recovery_candidate = None
    try:
        if not existing.published:
            _publish_draft(api, existing, upload, context)
        current = _verify_publication(api, existing, upload, context)
        # A summary write can fail after the release becomes public. The
        # final tag check and any recovery take priority over notifications.
        try:
            if not existing.published and current.published:
                recovery_candidate = current
                report_transition(
                    context.notify, PublicationState.RELEASE_PUBLISHED, current
                )
        finally:
            require_tag_target(api, current, context)
    except (MovedTagError, MissingTagError, TagLookupUnavailable) as error:
        try:
            report_transition(context.notify, tag_failure_state(error), current)
        finally:
            restored = restore_published_release(api, recovery_candidate)
        if restored is not None:
            report_transition(context.notify, PublicationState.DRAFT_RESTORED, restored)
        raise
    require(managed(current), f"Publication not confirmed: {tag}")
