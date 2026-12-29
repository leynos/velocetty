"""Domain contracts for release commands, independent of the GitHub CLI."""

from dataclasses import dataclass
from typing import Protocol

from artifacts import Upload
from policy import ChecksumManifest, WeeklyRelease, week

MARKER = "<!-- velocetty:weekly:v1 -->"


@dataclass(frozen=True)
class Build:
    """Identify the workflow run that owns release assets and links.

    Attributes
    ----------
    repository : str
        Repository name, such as ``owner/project``.
    server : str
        GitHub server base URL.
    run : str
        Initiating workflow run ID.
    sha : str
        Commit SHA used for the build.

    Example: ``Build("owner/project", url, run_id, commit_sha)``.
    """

    repository: str
    server: str
    run: str
    sha: str


def release_notes(tag: str, build: Build) -> str:
    """Describe the weekly build and link its verification material.

    Parameters
    ----------
    tag : str
        Weekly release tag.
    build : Build
        Repository, workflow run and commit identity.
    Returns
    -------
    str
        Markdown release notes with links to the build and install guide.
    Raises
    ------
    ValueError
        The tag does not identify a valid week.

    Example: ``release_notes(tag, build)`` creates the draft notes.
    """
    repo = f"{build.server}/{build.repository}"
    return (
        f"{MARKER}\nExperimental unsigned weekly for {week(tag)}. "
        f"[Commit]({repo}/commit/{build.sha}) · [Build and PTY checks]({repo}/actions/runs/{build.run})\n\n"
        "Select your OS and CPU. Extract the portable archive or use the native installer. "
        "Check the selected SHA256SUMS line against sha256sum or Get-FileHash before installation. "
        f"[Installation instructions]({repo}/blob/{build.sha}/docs/weekly-packages.md). "
        "Automatic updates default to the stable channel. Download subsequent weeklies manually."
    )


class MissingTagError(ValueError):
    """A successful GitHub ref listing omitted the exact weekly tag."""


class TagLookupUnavailable(RuntimeError):
    """The tag target could not be determined from a trustworthy response."""


class MovedTagError(ValueError):
    """The published or staged tag resolves to a different build."""


class ReleasePayloadError(ValueError):
    """The release service returned malformed release evidence."""


class ReleaseReader(Protocol):
    """Read release state without publication privileges.

    Methods distinguish confirmed tag absence from an inconclusive lookup.
    """

    def releases(self) -> list[WeeklyRelease]:
        """Return parsed release records from the service.

        Returns
        -------
        list[WeeklyRelease]
            Parsed release records.
        Raises
        ------
        ReleasePayloadError
            The response is malformed.

        Example: ``reader.releases()`` returns parsed release records.
        """
        ...

    def checksum_manifest(self, identity: int) -> ChecksumManifest:
        """Read one release's uploaded checksum manifest.

        Parameters
        ----------
        identity : int
            GitHub release ID.
        Returns
        -------
        ChecksumManifest
            Parsed entries bound to the original manifest bytes.
        Raises
        ------
        ValueError, KeyError, TypeError
            The asset is missing, duplicated or malformed.

        Example: ``reader.checksum_manifest(release_id)`` reads its manifest.
        """
        ...

    def tag_exists(self, tag: str) -> bool:
        """Check exact tag presence; raise if the lookup is inconclusive.

        Parameters
        ----------
        tag : str
            Weekly tag name.
        Returns
        -------
        bool
            Whether the exact tag exists.
        Raises
        ------
        TagLookupUnavailable
            The response cannot establish presence or absence.

        Example: ``reader.tag_exists(tag)`` checks the exact tag.
        """
        ...

    def target(self, tag: str) -> str:
        """Return the target SHA or distinguish missing from unknown tags.

        Parameters
        ----------
        tag : str
            Weekly tag name.
        Returns
        -------
        str
            Forty-character commit SHA.
        Raises
        ------
        MissingTagError
            A complete response confirms absence.
        TagLookupUnavailable
            The lookup cannot establish a target.

        Example: ``reader.target(tag)`` returns the target SHA.
        """
        ...


class ReleaseApi(ReleaseReader, Protocol):
    """Read and mutate releases without implicit write retries.

    Raises
    ------
    subprocess.SubprocessError, OSError
        A GitHub CLI request fails or cannot start.
    """

    def create_draft(self, tag: str, sha: str, notes: str) -> None:
        """Create a draft prerelease for the supplied tag and commit.

        Parameters
        ----------
        tag, sha : str
            Weekly tag and target commit.
        notes : str
            Release notes.

        Example: ``api.create_draft(tag, sha, notes)`` stages the release.
        """
        ...

    def upload(self, tag: str, upload: Upload) -> None:
        """Upload package files and their checksum manifest.

        Parameters
        ----------
        tag : str
            Release tag receiving the assets.
        upload : Upload
            Package paths and exact manifest bytes.

        Example: ``api.upload(tag, bundle)`` uploads the prepared assets.
        """
        ...

    def publish(self, tag: str) -> None:
        """Publish the staged prerelease without making it latest.

        Parameters
        ----------
        tag : str
            Release tag to publish.

        Example: ``api.publish(tag)`` publishes the prerelease.
        """
        ...

    def restore_draft(self, identity: int) -> None:
        """Return one release to draft state after interrupted publication.

        Parameters
        ----------
        identity : int
            GitHub release ID to restore.

        Example: ``api.restore_draft(release_id)`` hides the release again.
        """
        ...

    def delete(self, tag: str) -> None:
        """Delete a release and its matching Git tag after policy checks.

        Parameters
        ----------
        tag : str
            Release tag to delete.

        Example: ``api.delete(tag)`` removes the release and matching tag.
        """
        ...
