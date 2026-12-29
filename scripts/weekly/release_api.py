"""Translate weekly release operations into GitHub CLI commands."""

import json
import subprocess
from collections.abc import Callable
from itertools import chain
from pathlib import Path
from tempfile import TemporaryDirectory

from artifacts import collect_packages, digest
from policy import ChecksumManifest, WeeklyRelease, require, week
from release_payload import exact_tag_target, parse_manifest, release_record
from release_ports import (
    MARKER,
    Build,
    MissingTagError,
    ReleasePayloadError,
    ReleaseTransportError,
    TagLookupUnavailable,
    Upload,
)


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


def run_cli(*args: str) -> str:
    """Run one GitHub CLI command. Example: ``run_cli("api", endpoint)``.

    Parameters
    ----------
    *args : str
        Arguments passed after ``gh``.
    Returns
    -------
    str
    Raises
    ------
    subprocess.SubprocessError, OSError
    """
    return subprocess.check_output(["gh", *args], text=True, timeout=1200)


class Github:
    """Call GitHub CLI through a runner, e.g. ``Github(fake_run)``.

    Parameters
    ----------
    run : Callable[..., str]
        Text-output runner, defaulting to run_cli.
    root : Path | None
        Directory of validated job downloads, required only for upload.
    Notes
    -----
    Workflow concurrency serializes publish/retention runs; tag reads do not
    reserve refs against external writers.
    """

    def __init__(
        self, run: Callable[..., str] = run_cli, *, root: Path | None = None
    ) -> None:
        """Initialize with the documented runner, e.g. ``Github(fake_run)``."""
        self._run = run
        self.root = root

    def run(self, *args: str) -> str:
        """Translate transport failures. Example: ``api.run("api", endpoint)``.

        Parameters
        ----------
        *args : str
            Command arguments.
        Returns
        -------
        str
            Command output.
        Raises
        ------
        ReleaseTransportError
            The command could not start or complete.
        """
        try:
            return self._run(*args)
        except (subprocess.SubprocessError, OSError) as error:
            raise ReleaseTransportError("Release request failed") from error

    def releases(self) -> list[WeeklyRelease]:
        """List and validate all release pages. Example: ``api.releases()``.
        Returns
        -------
        list[WeeklyRelease]
        Raises
        ------
        ReleaseTransportError
            The GitHub request or local staging operation failed.
        ReleasePayloadError
        """
        raw = self.run(
            "api", "--paginate", "--slurp", "repos/{owner}/{repo}/releases?per_page=100"
        )
        try:
            pages = json.loads(raw)
        except ValueError as error:
            raise ReleasePayloadError("Invalid release listing") from error
        if not isinstance(pages, list) or not all(
            isinstance(page, list) for page in pages
        ):
            raise ReleasePayloadError("Invalid release pages")
        return [release_record(row) for row in chain.from_iterable(pages)]

    def checksum_manifest(self, identity: int) -> ChecksumManifest:
        """Read one uploaded checksum asset. Example: ``api.checksum_manifest(id)``.

        Parameters
        ----------
        identity : int
        Returns
        -------
        ChecksumManifest
        Raises
        ------
        ReleaseTransportError
            The GitHub request or local staging operation failed.
        ValueError, KeyError, TypeError
        """
        assets = json.loads(
            self.run(
                "api",
                f"repos/{{owner}}/{{repo}}/releases/{identity}/assets?per_page=100",
            )
        )
        manifests = [
            asset
            for asset in assets
            if asset.get("name") == "SHA256SUMS" and asset.get("state") == "uploaded"
        ]
        if len(manifests) != 1:
            raise ValueError(f"Expected one uploaded SHA256SUMS asset: {identity}")
        asset_id = manifests[0]["id"]
        content = self.run(
            "api",
            "-H",
            "Accept: application/octet-stream",
            f"repos/{{owner}}/{{repo}}/releases/assets/{asset_id}",
        )

        return parse_manifest(content)

    def _lookup_tag(self, tag: str) -> str | None:
        try:
            raw = self.run("api", "repos/{owner}/{repo}/git/matching-refs/tags/" + tag)
            return exact_tag_target(raw, tag)
        except (
            ReleaseTransportError,
            ValueError,
            KeyError,
            TypeError,
        ) as error:
            raise TagLookupUnavailable(
                f"Weekly tag lookup unavailable: {tag}"
            ) from error

    def tag_exists(self, tag: str) -> bool:
        """Check for an exact weekly tag. Example: ``api.tag_exists(tag)``.

        Parameters
        ----------
        tag : str
        Returns
        -------
        bool
        Raises
        ------
        TagLookupUnavailable
        """
        return self._lookup_tag(tag) is not None

    def target(self, tag: str) -> str:
        """Return the exact tag target. Example: ``api.target(tag)``.

        Parameters
        ----------
        tag : str
        Returns
        -------
        str
        Raises
        ------
        MissingTagError
        TagLookupUnavailable
        """
        sha = self._lookup_tag(tag)
        if sha is None:
            raise MissingTagError(f"Missing weekly tag: {tag}")
        return sha

    def create_draft(self, tag: str, build: Build) -> None:
        """Create a draft prerelease. Example: ``api.create_draft(tag, build)``.

        Parameters
        ----------
        tag : str
            Weekly tag.
        build : Build
            Commit and workflow identity.
        Raises
        ------
        ReleaseTransportError
            The GitHub request or local staging operation failed.
        """
        self.run(
            "release",
            "create",
            tag,
            "--draft",
            "--prerelease",
            "--latest=false",
            "--target",
            build.sha,
            "--title",
            f"Velocetty {tag}",
            "--notes",
            release_notes(tag, build),
        )

    def upload(self, tag: str, upload: Upload) -> None:
        """Upload packages and checksum manifest. Example: ``api.upload(tag, bundle)``.

        Parameters
        ----------
        tag : str
            Release tag.
        upload : Upload
            Package paths and exact checksum bytes.
        Notes
        -----
        A temporary manifest is removed when the upload attempt ends.
        Raises
        ------
        ReleaseTransportError
            The GitHub request or local staging operation failed.
        ValueError, KeyError
            A package changed or is missing from the prepared release.
        """
        if self.root is None:
            raise ValueError("Missing upload directory")
        try:
            paths, _ = collect_packages(self.root)
            require(
                set(paths) == set(upload.names), "Package names changed before upload"
            )
            for name, path in paths.items():
                require(
                    digest(path) == upload.expected[name],
                    "Package changed before upload",
                )
            with TemporaryDirectory() as folder:
                sums = Path(folder) / "SHA256SUMS"
                sums.write_bytes(upload.sums)
                self.run(
                    "release",
                    "upload",
                    tag,
                    *(str(paths[name]) for name in upload.names),
                    str(sums),
                    "--clobber",
                )
        except OSError as error:
            raise ReleaseTransportError("Could not stage release packages") from error

    def publish(self, tag: str) -> None:
        """Publish a prerelease without making it latest. Example: ``api.publish(tag)``.

        Parameters
        ----------
        tag : str
            Weekly release tag.
        Raises
        ------
        ReleaseTransportError
            The GitHub request or local staging operation failed.
        """
        self.run(
            "release", "edit", tag, "--draft=false", "--prerelease", "--latest=false"
        )

    def restore_draft(self, identity: int) -> None:
        """Restore a release to draft state. Example: ``api.restore_draft(id)``.

        Parameters
        ----------
        identity : int
            GitHub release ID.
        Raises
        ------
        ReleaseTransportError
            The GitHub request or local staging operation failed.
        """
        self.run(
            "api",
            "--method",
            "PATCH",
            f"repos/{{owner}}/{{repo}}/releases/{identity}",
            "-F",
            "draft=true",
        )

    def delete(self, tag: str) -> None:
        """Delete a release and matching Git tag. Example: ``api.delete(tag)``.

        Parameters
        ----------
        tag : str
            Managed weekly tag.
        Notes
        -----
        The caller verifies ownership and retention eligibility first.
        Raises
        ------
        ReleaseTransportError
            The GitHub request or local staging operation failed.
        """
        self.run("release", "delete", tag, "--yes", "--cleanup-tag")
