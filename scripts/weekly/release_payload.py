"""Parse GitHub payloads without issuing commands or reading package files."""

import json
import re
from hashlib import sha256

from policy import ChecksumManifest, ReleaseOwnership, WeeklyRelease, require
from release_ports import (
    MARKER,
    ReleasePayloadError,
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
