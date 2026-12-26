"""Publish a verified weekly from trusted native jobs. Cleanup is separately enabled."""

import json
import os
import subprocess
import sys
from pathlib import Path

from policy import (
    MARKER,
    Package,
    digest,
    expected_packages,
    managed,
    manifest,
    retention,
    week,
)


def gh(*arguments: str) -> str:
    """Return GitHub CLI output, aborting on any failed operation."""
    return subprocess.check_output(["gh", *arguments], text=True, timeout=1200)


def pages() -> list[list[dict]]:
    """Read every release page, including drafts visible to the publishing token."""
    return json.loads(
        gh("api", "--paginate", "--slurp", "repos/{owner}/{repo}/releases?per_page=100")
    )


def find(tag: str) -> dict | None:
    """Reject ambiguous tag ownership, including duplicate drafts."""
    matches = [r for page in pages() for r in page if r["tag_name"] == tag]
    if len(matches) > 1:
        raise ValueError("Multiple releases share the tag")
    return next(iter(matches), None)


def upload_set(root: Path, tag: str, sha: str) -> dict[str, str]:
    """Validate trusted job receipts and hash the exact assets for remote comparison."""
    records = receipts(root)
    output = collect_packages(root)
    sums = manifest(output, records, tag, sha)
    if len(list(output.iterdir())) != len(records):
        raise ValueError("Unexpected packages")
    (output / "SHA256SUMS").write_bytes(sums.encode())
    return {asset.name: "sha256:" + digest(asset) for asset in output.iterdir()}


def receipts(root: Path):
    return [
        Package(**record)
        for receipt in root.glob("*/*.json")
        for record in json.loads(receipt.read_text())
    ]


def collect_packages(root: Path):
    output = root / "publish"
    output.mkdir()
    for package in root.glob("*/*"):
        if package.suffix == ".json":
            continue
        if not package.is_file() or package.is_symlink():
            raise ValueError("Unexpected artifact")
        (output / package.name).hardlink_to(package)
    return output


def verify_assets(release: dict, expected: dict[str, str]):
    """Require an exact asset set, including GitHub's digest for each upload."""
    assets = release["assets"]
    actual = {
        item["name"]: item.get("digest")
        for item in assets
        if item["state"] == "uploaded"
    }
    if actual != expected or len(assets) != len(expected):
        raise ValueError("Remote assets differ")


def validate_owner(release: dict, sha: str):
    """Never replace manual releases, moved targets or unrelated drafts."""
    if not managed({**release, "draft": False}) or release["target_commitish"] != sha:
        raise ValueError("Unmanaged release or different weekly commit")


def publish(root: Path, tag: str, sha: str):
    """Resume a partial draft or verify an already published retry."""
    expected = upload_set(root, tag, sha)
    existing = prepare(tag, sha)
    if existing["draft"]:
        upload(root, expected, tag)
    final = published(tag)
    validate_owner(final, sha)
    verify_assets(final, expected)


def prepare(tag, sha):
    existing = find(tag)
    if existing is None:
        create_draft(tag, sha)
        existing = find(tag)
    if existing is None:
        raise ValueError("Missing draft")
    validate_owner(existing, sha)
    return existing


def upload(root, expected, tag):
    filenames = [str(root / "publish" / name) for name in expected]
    gh("release", "upload", tag, *filenames, "--clobber")
    verify_assets(find(tag), expected)
    gh("release", "edit", tag, "--draft=false", "--prerelease", "--latest=false")


def published(tag):
    release = find(tag)
    if not release or not managed(release):
        raise ValueError("Publication not confirmed")
    return release


def create_draft(tag: str, sha: str):
    """Refuse an existing tag even when there is no corresponding release."""
    if (
        gh(
            "api",
            f"repos/{{owner}}/{{repo}}/git/matching-refs/tags/{tag}",
            "--jq",
            "length",
        ).strip()
        != "0"
    ):
        raise ValueError("Tag already exists")
    repo = os.environ["GITHUB_SERVER_URL"] + "/" + os.environ["GITHUB_REPOSITORY"]
    run = os.environ["GITHUB_RUN_ID"]
    notes = (
        f"{MARKER}\nExperimental unsigned weekly for {week(tag)}. "
        f"[Commit]({repo}/commit/{sha}) · [Build and PTY checks]({repo}/actions/runs/{run})\n\n"
        "Select your OS and CPU. Extract the portable archive or use the native installer. "
        "Check the selected SHA256SUMS line against sha256sum or Get-FileHash before installation. "
        "These packages do not opt you into an update channel."
    )
    gh(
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


def cleanup(tag: str):
    """Recheck the newest complete weekly before considering older managed releases."""
    verify_complete(published(tag))
    for old in retention(pages(), tag):
        remove(old)


def verify_complete(release):
    expected = expected_packages(release["tag_name"]) | {"SHA256SUMS"}
    actual = {asset["name"] for asset in release["assets"] if verified(asset)}
    if actual != expected or len(release["assets"]) != len(expected):
        raise ValueError("Incomplete weekly")


def verified(asset):
    return asset["state"] == "uploaded" and bool(asset.get("digest"))


def remove(old):
    tag = old["tag_name"]
    if find(tag) != old:
        raise ValueError("Candidate changed")
    verify_complete(old)
    ref = gh(
        "api", "repos/{owner}/{repo}/git/ref/tags/" + tag, "--jq", ".object.sha"
    ).strip()
    if ref != old["target_commitish"]:
        raise ValueError("Moved weekly tag")
    gh("release", "delete", tag, "--yes", "--cleanup-tag")


if __name__ == "__main__":
    mode, selected = sys.argv[1:]
    week(selected)
    if mode == "publish":
        publish(Path("artifacts"), selected, os.environ["GITHUB_SHA"])
    elif mode == "cleanup":
        cleanup(selected)
    else:
        raise ValueError("Unknown weekly operation")
