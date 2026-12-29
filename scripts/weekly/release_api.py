"""Translate GitHub CLI results into immutable records for the weekly workflow.

Only this adapter knows the release payload shape and command syntax.
"""

import json
import re
import subprocess
from collections.abc import Callable
from hashlib import sha256
from itertools import chain
from pathlib import Path
from tempfile import TemporaryDirectory

from artifacts import Upload
from policy import ChecksumManifest, ReleaseOwnership, WeeklyRelease, require
from release_ports import (
    MARKER,
    MissingTagError,
    ReleasePayloadError,
    TagLookupUnavailable,
)


def parse_manifest(content: str) -> ChecksumManifest:
    """Parse strict checksum records. Example: ``parse_manifest(text)``.

    Parameters
    ----------
    content : str
        UTF-8 manifest text.
    Returns
    -------
    ChecksumManifest
    Raises
    ------
    ValueError
    """
    entries = {}
    for line in content.splitlines():
        match = re.fullmatch(r"([0-9a-f]{64})  (.+)", line)
        require(match is not None, "Invalid SHA256SUMS")
        digest, name = match.groups()
        require(name not in entries, f"Duplicate SHA256SUMS entry: {name}")
        entries[name] = digest
    return ChecksumManifest(entries, sha256(content.encode("utf-8")).hexdigest())


def validated_ref(row: dict, prefix: str) -> tuple[str, str]:
    """Validate one matching-ref row. Example: ``validated_ref(row, prefix)``.

    Parameters
    ----------
    row : dict
        GitHub reference record.
    prefix : str
        Required reference prefix.
    Returns
    -------
    tuple[str, str]
    Raises
    ------
    KeyError, TypeError, ValueError
    """
    ref = row["ref"]
    if not isinstance(ref, str) or not ref.startswith(prefix):
        raise ValueError("Unexpected tag ref")
    sha = row["object"]["sha"]
    if not re.fullmatch(r"[0-9a-f]{40}", sha):
        raise ValueError("Invalid tag target")
    return ref, sha


def exact_tag_target(raw: str, tag: str) -> str | None:
    """Find an exact tag in complete refs JSON. Example: ``exact_tag_target(raw, tag)``.

    Parameters
    ----------
    raw : str
        JSON matching-ref response.
    tag : str
        Exact tag name without the ref prefix.
    Returns
    -------
    str | None
    Raises
    ------
    ValueError, TypeError, KeyError
    """
    rows = json.loads(raw)
    if not isinstance(rows, list):
        raise TypeError("Expected a list of matching refs")
    exact = f"refs/tags/{tag}"
    refs = (validated_ref(row, exact) for row in rows)
    matches = [sha for ref, sha in refs if ref == exact]
    if not matches:
        return None
    (target,) = matches
    return target


def uploaded_digest(asset: dict) -> str:
    """Return SHA256 only for a completed upload. Example: ``uploaded_digest(asset)``.

    Parameters
    ----------
    asset : dict
        GitHub release asset.
    Returns
    -------
    str
    Raises
    ------
    KeyError
    """
    digest = asset.get("digest")
    if asset["state"] != "uploaded" or not isinstance(digest, str):
        return ""
    return digest.removeprefix("sha256:") if digest.startswith("sha256:") else ""


def _parse_record(row: dict) -> WeeklyRelease:
    """Keep stable release identity and each individual upload, including failed ones."""
    assets = tuple(
        sorted(
            (
                item["name"],
                uploaded_digest(item),
            )
            for item in row["assets"]
        )
    )
    ownership = ReleaseOwnership(
        (row.get("author") or {}).get("login") == "github-actions[bot]",
        (row.get("body") or "").startswith(MARKER + "\n"),
        row["prerelease"] is True,
    )
    return WeeklyRelease(
        row["id"],
        row["tag_name"],
        row["target_commitish"],
        row["draft"] is False,
        ownership,
        assets,
    )


def release_record(row: dict) -> WeeklyRelease:
    """Validate and translate one release payload. Example: ``release_record(row)``.

    Parameters
    ----------
    row : dict
        GitHub release payload.
    Returns
    -------
    WeeklyRelease
    Raises
    ------
    ReleasePayloadError
    """
    try:
        return _parse_record(row)
    except (AttributeError, KeyError, TypeError, ValueError) as error:
        raise ReleasePayloadError("Invalid release record") from error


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
        Text-output runner; defaults to :func:`run_cli`.
    Raises
    ------
    subprocess.SubprocessError, OSError
    Notes
    -----
    Workflow concurrency serializes publish/retention runs; tag reads do not
    reserve refs against external writers.
    """

    def __init__(self, run: Callable[..., str] = run_cli) -> None:
        """Initialize with the documented runner, e.g. ``Github(fake_run)``."""
        self.run = run

    def releases(self) -> list[WeeklyRelease]:
        """List and validate all release pages. Example: ``api.releases()``.
        Returns
        -------
        list[WeeklyRelease]
        Raises
        ------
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
            subprocess.SubprocessError,
            OSError,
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

    def create_draft(self, tag: str, sha: str, notes: str) -> None:
        """Create a draft prerelease. Example: ``api.create_draft(tag, sha, notes)``.

        Parameters
        ----------
        tag, sha : str
            Weekly tag and target commit.
        notes : str
            Release notes.
        """
        self.run(
            "release",
            "create",
            tag,
            "--draft",
            "--prerelease",
            "--latest=false",
            "--target",
            sha,
            "--title",
            f"Velocetty {tag}",
            "--notes",
            notes,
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
        """
        with TemporaryDirectory() as folder:
            sums = Path(folder) / "SHA256SUMS"
            sums.write_bytes(upload.sums)
            self.run(
                "release",
                "upload",
                tag,
                *map(str, upload.files),
                str(sums),
                "--clobber",
            )

    def publish(self, tag: str) -> None:
        """Publish a prerelease without making it latest. Example: ``api.publish(tag)``.

        Parameters
        ----------
        tag : str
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
        Notes
        -----
        The caller verifies ownership and retention eligibility first.
        """
        self.run("release", "delete", tag, "--yes", "--cleanup-tag")
