"""Describe observed weekly publication transitions without performing GitHub I/O."""

from collections.abc import Callable
from dataclasses import dataclass
from enum import Enum

from policy import WeeklyRelease
from release_ports import Build, MissingTagError, MovedTagError, TagLookupUnavailable


class PublicationState(Enum):
    DRAFT_CREATED = "draft created"
    UPLOAD_VERIFIED = "upload verified"
    RELEASE_PUBLISHED = "release published"
    MOVED_TAG_REFUSED = "publication refused (moved tag)"
    DRAFT_RESTORED = "draft restored"
    MISSING_TAG_REFUSED = "publication refused (missing tag)"
    TAG_UNAVAILABLE = "publication unconfirmed (tag lookup unavailable)"


Reporter = Callable[[str], None]


@dataclass(frozen=True)
class PublicationContext:
    build: Build
    notify: Reporter | None = None


def report_transition(
    notify: Reporter | None, state: PublicationState, release: WeeklyRelease
) -> None:
    """Report one state change without disclosing asset contents.

    Parameters
    ----------
    notify : Reporter | None
        Receives the audit message when configured.
    state : PublicationState
        Observed publication transition.
    release : WeeklyRelease
        Release snapshot under consideration.
    """
    if notify is None:
        return
    notify(
        f"{release.tag}: {state.value}; release {release.identity}; "
        f"commit {release.commit}"
    )


def tag_failure_state(
    error: MovedTagError | MissingTagError | TagLookupUnavailable,
) -> PublicationState:
    """Keep absence distinct from failed or conflicting reads.

    Parameters
    ----------
    error : MovedTagError | MissingTagError | TagLookupUnavailable
        Tag lookup failure to classify.

    Returns
    -------
    PublicationState
        Transition corresponding to the failed lookup.
    """
    if isinstance(error, MissingTagError):
        return PublicationState.MISSING_TAG_REFUSED
    if isinstance(error, MovedTagError):
        return PublicationState.MOVED_TAG_REFUSED
    return PublicationState.TAG_UNAVAILABLE
