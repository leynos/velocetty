"""Validate offline installer qualification receipts.

Example::

    python3 scripts/weekly/qualification.py weekly-2026-12-28 <commit> artifacts qualification-evidence

The validator confirms six target records and ties each tested installer to
the package upload receipts. It does not perform installation or signature
verification.
"""

import json
import re
import sys
from dataclasses import dataclass
from datetime import timedelta
from pathlib import Path

from artifacts import Upload, upload_set
from policy import ARCHES, FORMATS, require, week

INSTALLER_FORMATS = {"linux": "rpm", "windows": "msi", "macos": "pkg"}
RECEIPT_KEYS = {
    "tag",
    "commit",
    "platform",
    "arch",
    "previous_tag",
    "installed",
    "removed",
    "upgraded_from",
    "upgrade_succeeded",
    "pty_smoke",
    "signature",
    "installer",
}


@dataclass(frozen=True)
class TargetEvidence:
    """The validated install and upgrade observations for one native target."""

    platform: str
    arch: str
    previous_tag: str
    upgraded_from: str
    installed: bool
    removed: bool
    upgrade_succeeded: bool
    pty_smoke: bool
    signature_state: str
    disclosure: str
    installer_name: str
    installer_sha256: str


def _unique_object(pairs: list[tuple[str, object]]) -> dict[str, object]:
    """Reject duplicate object keys before JSON can overwrite earlier values."""
    result = {}
    for key, value in pairs:
        require(key not in result, f"Duplicate JSON key: {key}")
        result[key] = value
    return result


def _object(value: object, keys: set[str], label: str) -> dict[str, object]:
    """Require one object with exactly the declared fields."""
    if type(value) is not dict:
        raise ValueError(f"Invalid {label}: expected an object")
    result: dict[str, object] = value
    require(set(result) == keys, f"Invalid {label}: unexpected fields")
    return result


def _string(value: object, label: str) -> str:
    """Require nonempty text without trimming the recorded value."""
    if type(value) is not str:
        raise ValueError(f"Invalid {label}: expected nonempty text")
    require(
        bool(value.strip()) and value == value.strip(),
        f"Invalid {label}: expected nonempty text",
    )
    return value


def _true(value: object, label: str) -> bool:
    """Require an explicit successful boolean result."""
    require(type(value) is bool and value, f"Qualification failed: {label}")
    return True


def _json_object(path: Path, keys: set[str], label: str) -> dict[str, object]:
    """Read a strict JSON object and preserve a useful source label on errors."""
    try:
        value = json.loads(
            path.read_text(encoding="utf-8"), object_pairs_hook=_unique_object
        )
    except (OSError, UnicodeDecodeError, json.JSONDecodeError) as error:
        raise ValueError(f"Invalid {label}: {path.name}") from error
    return _object(value, keys, label)


def _expected_previous_tag(tag: str) -> str:
    """Return the Monday immediately before the selected weekly tag."""
    return f"weekly-{week(tag) - timedelta(days=7)}"


def _expected_installer(tag: str, platform: str, arch: str) -> str:
    """Select the installable format for a platform and CPU target."""
    extension = INSTALLER_FORMATS[platform]
    return f"Velocetty-{tag}-{platform}-{arch}.{extension}"


def _read_target(
    path: Path,
    tag: str,
    commit: str,
    package_hashes: dict[str, str],
) -> TargetEvidence:
    """Validate one target record against the matching uploaded package."""
    data = _json_object(path, RECEIPT_KEYS, "qualification receipt")
    receipt_tag = _string(data["tag"], f"{path.name} tag")
    receipt_commit = _string(data["commit"], f"{path.name} commit")
    platform = _string(data["platform"], f"{path.name} platform")
    arch = _string(data["arch"], f"{path.name} arch")
    require(receipt_tag == tag, f"Wrong weekly tag: {path.name}")
    require(receipt_commit == commit, f"Wrong commit: {path.name}")
    require(platform in FORMATS and arch in ARCHES, f"Unsupported target: {path.name}")
    require(
        path.name == f"{platform}-{arch}.json", f"Wrong target filename: {path.name}"
    )

    previous_tag = _string(data["previous_tag"], f"{path.name} previous_tag")
    require(
        previous_tag == _expected_previous_tag(tag),
        f"Expected the previous Monday tag: {path.name}",
    )
    upgraded_from = _string(data["upgraded_from"], f"{path.name} upgraded_from")
    installed = _true(data["installed"], f"{path.name} installation")
    removed = _true(data["removed"], f"{path.name} removal")
    upgrade_succeeded = _true(data["upgrade_succeeded"], f"{path.name} upgrade")
    pty_smoke = _true(data["pty_smoke"], f"{path.name} PTY smoke")

    signature = _object(
        data["signature"], {"state", "disclosure"}, f"{path.name} signature"
    )
    signature_state = _string(signature["state"], f"{path.name} signature state")
    require(
        signature_state in {"signed", "unsigned"},
        f"Invalid signature state: {path.name}",
    )
    disclosure = _string(signature["disclosure"], f"{path.name} signature disclosure")

    installer = _object(data["installer"], {"name", "sha256"}, f"{path.name} installer")
    installer_name = _string(installer["name"], f"{path.name} installer name")
    installer_sha256 = _string(installer["sha256"], f"{path.name} installer SHA-256")
    require(
        re.fullmatch(r"[0-9a-f]{64}", installer_sha256),
        f"Invalid installer SHA-256: {path.name}",
    )
    expected_name = _expected_installer(tag, platform, arch)
    require(installer_name == expected_name, f"Wrong installer package: {path.name}")
    require(
        package_hashes.get(installer_name) == f"sha256:{installer_sha256}",
        f"Installer digest differs from package upload: {path.name}",
    )
    return TargetEvidence(
        platform,
        arch,
        previous_tag,
        upgraded_from,
        installed,
        removed,
        upgrade_succeeded,
        pty_smoke,
        signature_state,
        disclosure,
        installer_name,
        installer_sha256,
    )


def _validated_upload_set(package_root: Path, tag: str, commit: str) -> Upload:
    """Validate weekly package identity before reading qualification evidence.

    Example: `_validated_upload_set(root, tag, sha)` returns the upload set or
    raises before evidence from another package revision can be accepted.
    """
    week(tag)
    require(re.fullmatch(r"[0-9a-f]{40}", commit), "Invalid commit")
    require(
        not package_root.is_symlink() and package_root.is_dir(),
        "Invalid package artifact directory",
    )
    return upload_set(package_root, tag, commit)


def _has_exact_evidence_files(
    paths: tuple[Path, ...], expected_names: set[str]
) -> bool:
    """Check the receipt set is complete, regular, and free of symbolic links.

    Example: six expected regular files return `True`; missing or extra files
    return `False`.
    """
    return (
        len(paths) == len(expected_names)
        and all(not path.is_symlink() and path.is_file() for path in paths)
        and {path.name for path in paths} == expected_names
    )


def _qualification_paths(evidence_root: Path) -> tuple[Path, ...]:
    """Require exactly the six regular target receipts in the evidence folder.

    Example: `_qualification_paths(folder)` returns six sorted receipt paths
    or raises when a receipt is missing, extra, or a symbolic link.
    """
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


def validate_qualification(
    tag: str,
    commit: str,
    package_root: Path,
    evidence_root: Path,
) -> tuple[TargetEvidence, ...]:
    """Validate all six installers and their exact uploaded package digests.

    Example: `validate_qualification(tag, sha, artifacts, evidence)` returns six
    target records or raises `ValueError` before publication can use the evidence.
    """
    uploaded = _validated_upload_set(package_root, tag, commit)
    paths = _qualification_paths(evidence_root)
    return tuple(_read_target(path, tag, commit, uploaded.expected) for path in paths)


def main(arguments: list[str]) -> None:
    """Validate the weekly package and evidence directories from the CLI."""
    if len(arguments) != 4:
        raise SystemExit(
            "usage: qualification.py <tag> <commit> <package-artifact-root> <evidence-dir>"
        )
    tag, commit, package_root, evidence_root = arguments
    records = validate_qualification(
        tag, commit, Path(package_root), Path(evidence_root)
    )
    print(f"Validated {len(records)} installer qualification targets for {tag}")


if __name__ == "__main__":
    main(sys.argv[1:])
