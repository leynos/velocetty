"""Translate GitHub CLI results into immutable records for the weekly workflow.

Only this adapter knows the release payload shape and command syntax.
"""

import json
import re
import subprocess
from collections.abc import Callable
from dataclasses import dataclass
from hashlib import sha256
from pathlib import Path
from typing import Protocol

from policy import ChecksumManifest, ReleaseOwnership, WeeklyRelease, require, week


def parse_manifest(content: str) -> ChecksumManifest:
    """Parse exact two-space SHA256SUMS records and bind the original bytes."""
    entries = {}
    for line in content.splitlines():
        match = re.fullmatch(r"([0-9a-f]{64})  (.+)", line)
        require(match is not None, "Invalid SHA256SUMS")
        digest, name = match.groups()
        require(name not in entries, f"Duplicate SHA256SUMS entry: {name}")
        entries[name] = digest
    return ChecksumManifest(entries, sha256(content.encode("utf-8")).hexdigest())


MARKER = "<!-- velocetty:weekly:v1 -->"


@dataclass(frozen=True)
class Build:
    """The initiating workflow run determines every asset and link."""

    repository: str
    server: str
    run: str
    sha: str


def release_notes(tag: str, build: Build) -> str:
    """Identify the build and explain the default stable updater."""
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


def validated_ref(row: dict, prefix: str) -> tuple[str, str]:
    """Reject malformed rows before inferring that an exact tag is absent."""
    ref = row["ref"]
    if not isinstance(ref, str) or not ref.startswith(prefix):
        raise ValueError("Unexpected tag ref")
    sha = row["object"]["sha"]
    if not re.fullmatch(r"[0-9a-f]{40}", sha):
        raise ValueError("Invalid tag target")
    return ref, sha


def exact_tag_target(raw: str, tag: str) -> str | None:
    """Ignore longer prefix matches, e.g. weekly-2026-12-21-backup."""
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


class ReleaseReader(Protocol):
    """Inspect releases, manifests and tags without publication privileges."""

    def releases(self) -> list[WeeklyRelease]: ...
    def checksum_manifest(self, identity: int) -> ChecksumManifest: ...
    def tag_exists(self, tag: str) -> bool: ...
    def target(self, tag: str) -> str:
        """Raise MissingTagError for confirmed absence or TagLookupUnavailable for uncertainty."""
        ...


class ReleaseApi(ReleaseReader, Protocol):
    """Operations raise subprocess.SubprocessError on CLI failure. Never retry writes implicitly."""

    def create_draft(self, tag: str, sha: str, notes: str) -> None: ...
    def upload(self, tag: str, files: tuple[Path, ...]) -> None: ...
    def publish(self, tag: str) -> None: ...
    def restore_draft(self, identity: int) -> None: ...
    def delete(self, tag: str) -> None: ...


def uploaded_digest(asset: dict) -> str:
    """Reject unfinished uploads and digests without GitHub's algorithm prefix."""
    digest = asset.get("digest")
    if asset["state"] != "uploaded" or not isinstance(digest, str):
        return ""
    return digest.removeprefix("sha256:") if digest.startswith("sha256:") else ""


def release_record(row: dict) -> WeeklyRelease:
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


def run_cli(*args: str) -> str:
    """Bound a single GitHub operation and propagate non-zero exits."""
    return subprocess.check_output(["gh", *args], text=True, timeout=1200)


class Github:
    """The publication workflow supplies the real runner. Adapter tests inject a recorder."""

    def __init__(self, run: Callable[..., str] = run_cli) -> None:
        self.run = run

    def releases(self) -> list[WeeklyRelease]:
        raw = self.run(
            "api", "--paginate", "--slurp", "repos/{owner}/{repo}/releases?per_page=100"
        )
        return [release_record(row) for page in json.loads(raw) for row in page]

    def checksum_manifest(self, identity: int) -> ChecksumManifest:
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
        """Only a complete response can establish absence. CLI errors are ambiguous."""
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
        return self._lookup_tag(tag) is not None

    def target(self, tag: str) -> str:
        sha = self._lookup_tag(tag)
        if sha is None:
            raise MissingTagError(f"Missing weekly tag: {tag}")
        return sha

    def create_draft(self, tag: str, sha: str, notes: str) -> None:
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

    def upload(self, tag: str, files: tuple[Path, ...]) -> None:
        self.run("release", "upload", tag, *map(str, files), "--clobber")

    def publish(self, tag: str) -> None:
        self.run(
            "release", "edit", tag, "--draft=false", "--prerelease", "--latest=false"
        )

    def restore_draft(self, identity: int) -> None:
        self.run(
            "api",
            "--method",
            "PATCH",
            f"repos/{{owner}}/{{repo}}/releases/{identity}",
            "-F",
            "draft=true",
        )

    def delete(self, tag: str) -> None:
        self.run("release", "delete", tag, "--yes", "--cleanup-tag")
