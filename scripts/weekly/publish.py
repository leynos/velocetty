"""Coordinate weekly publication from verified job artifacts through the release API.

The workflow runs cleanup separately. Only the CLI reads GitHub environment values.
"""

import os
import sys
from dataclasses import dataclass
from pathlib import Path
from tempfile import TemporaryDirectory

from artifacts import upload_set
from policy import (
    MARKER,
    ReleaseRecord,
    managed,
    require,
    validate_owner,
    verify_assets,
    week,
)
from release_api import Github, ReleaseApi
from retention import cleanup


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


def find(api: ReleaseApi, tag: str) -> ReleaseRecord | None:
    """Reject ambiguous ownership across pages, including duplicate drafts."""
    matches = [r for page in api.pages() for r in page if r.tag == tag]
    require(len(matches) <= 1, f"Multiple releases share the tag: {tag}")
    return next(iter(matches), None)


def create_draft(api: ReleaseApi, tag: str, build: Build):
    """Never attach a new draft to a pre-existing tag."""
    require(not api.tag_exists(tag), f"Tag already exists: {tag}")
    api.create_draft(tag, build.sha, release_notes(tag, build))


def ensure_draft(api: ReleaseApi, tag: str, build: Build) -> ReleaseRecord:
    """Create only a missing draft. An existing published release is a read-only retry."""
    existing = find(api, tag)
    if existing is None:
        create_draft(api, tag, build)
        existing = find(api, tag)
    if existing is None:
        raise ValueError(f"Missing draft: {tag}")
    validate_owner(existing, build.sha)
    if existing.draft and api.tag_exists(tag):
        require(api.target(tag) == build.sha, f"Moved weekly tag: {tag}")
    return existing


def checked_release(
    api: ReleaseApi, original: ReleaseRecord, expected: dict[str, str]
) -> ReleaseRecord:
    """A replaced draft or mismatched remote upload must not become visible."""
    current = find(api, original.tag)
    if current is None or current.identity != original.identity:
        raise ValueError(f"Release changed: {original.tag}")
    validate_owner(current, original.target)
    verify_assets(current, expected)
    return current


def publish(api: ReleaseApi, root: Path, tag: str, build: Build):
    """Validate all ten packages before allowing a single remote mutation."""
    upload = upload_set(root, tag, build.sha)
    existing = ensure_draft(api, tag, build)
    if existing.draft:
        with TemporaryDirectory() as folder:
            sums = Path(folder) / "SHA256SUMS"
            sums.write_bytes(upload.sums)
            api.upload(tag, (*upload.files, sums))
        staged = checked_release(api, existing, upload.expected)
        require(staged.draft, f"Draft changed: {tag}")
        if api.tag_exists(tag):
            require(api.target(tag) == build.sha, f"Moved weekly tag: {tag}")
        api.publish(tag)
    final = checked_release(api, existing, upload.expected)
    require(api.target(tag) == build.sha, f"Moved weekly tag: {tag}")
    require(managed(final), f"Publication not confirmed: {tag}")


if __name__ == "__main__":
    mode, selected = sys.argv[1:]
    week(selected)
    client = Github()
    if mode == "publish":
        build = Build(
            *(
                os.environ["GITHUB_" + key]
                for key in ("REPOSITORY", "SERVER_URL", "RUN_ID", "SHA")
            )
        )
        publish(client, Path("artifacts"), selected, build)
    elif mode == "cleanup":
        summary = os.environ.get("GITHUB_STEP_SUMMARY")
        cleanup(client, selected, Path(summary) if summary else None)
    else:
        raise ValueError("Unknown weekly operation")
