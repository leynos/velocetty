"""Load uploaded packages and qualification receipts for domain validation."""

import json
import re
from pathlib import Path

from artifacts import upload_set
from policy import ARCHES, FORMATS, require, week
from qualification import TargetEvidence, parse_target_evidence
from release_ports import Upload


def _unique_object(pairs: list[tuple[str, object]]) -> dict[str, object]:
    """Reject duplicate object keys before JSON can overwrite earlier values."""
    result = {}
    for key, value in pairs:
        require(key not in result, f"Duplicate JSON key: {key}")
        result[key] = value
    return result


def _json_object(path: Path, label: str) -> dict[str, object]:
    """Read one unique-key JSON object and preserve its source on errors."""
    try:
        value = json.loads(
            path.read_text(encoding="utf-8"), object_pairs_hook=_unique_object
        )
    except (OSError, UnicodeDecodeError, json.JSONDecodeError) as error:
        raise ValueError(f"Invalid {label}: {path.name}") from error
    if type(value) is not dict:
        raise ValueError(f"Invalid {label}: expected an object")
    return value


def _has_exact_evidence_files(
    paths: tuple[Path, ...], expected_names: set[str]
) -> bool:
    """Check that receipts are complete, regular files without symbolic links."""
    return (
        len(paths) == len(expected_names)
        and all(not path.is_symlink() and path.is_file() for path in paths)
        and {path.name for path in paths} == expected_names
    )


def _qualification_paths(evidence_root: Path) -> tuple[Path, ...]:
    """Require exactly the six regular target receipts in the evidence folder."""
    require(
        not evidence_root.is_symlink() and evidence_root.is_dir(),
        "Invalid qualification directory",
    )
    expected_names = {
        f"{platform}-{arch}.json" for platform in FORMATS for arch in ARCHES
    }
    paths = tuple(evidence_root.iterdir())
    require(
        _has_exact_evidence_files(paths, expected_names),
        "Qualification evidence must contain exactly six target files",
    )
    return tuple(sorted(paths))


def _read_target(path: Path, tag: str, commit: str) -> TargetEvidence:
    """Load and parse one receipt without applying cross-target policy."""
    data = _json_object(path, "qualification receipt")
    return parse_target_evidence(path.name, data, tag, commit)


def _validated_upload_set(package_root: Path, tag: str, commit: str) -> Upload:
    """Read and validate the package upload before accepting its evidence."""
    week(tag)
    require(re.fullmatch(r"[0-9a-f]{40}", commit), "Invalid commit")
    require(
        not package_root.is_symlink() and package_root.is_dir(),
        "Invalid package artifact directory",
    )
    return upload_set(package_root, tag, commit)


def load_qualification_inputs(
    tag: str,
    commit: str,
    package_root: Path,
    evidence_root: Path,
) -> tuple[dict[str, str], tuple[TargetEvidence, ...]]:
    """Load package digests and typed observations for the pure validator.

    Example: `load_qualification_inputs(tag, sha, packages, evidence)` returns
    uploaded package hashes and six parsed target observations.

    Parameters
    ----------
    tag : str
        Monday release identifier shared by all target jobs.
    commit : str
        Full source revision shared by all target jobs.
    package_root : Path
        Directory containing downloaded package artefacts.
    evidence_root : Path
        Directory containing the six target qualification receipts.

    Returns
    -------
    tuple[dict[str, str], tuple[TargetEvidence, ...]]
        Uploaded package digests and parsed evidence in stable target order.

    Raises
    ------
    OSError
        The package or evidence directories cannot be read.
    ValueError
        The upload set or receipt files are invalid.
    """
    uploaded = _validated_upload_set(package_root, tag, commit)
    paths = _qualification_paths(evidence_root)
    records = tuple(_read_target(path, tag, commit) for path in paths)
    return dict(uploaded.expected), records
