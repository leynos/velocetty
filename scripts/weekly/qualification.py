"""Validate offline native installer and portable package evidence.

Example::

    python3 scripts/weekly/qualification.py weekly-2026-12-28 <commit> artifacts qualification-evidence

The validator confirms six target records and ties each tested package to the
upload receipts. Windows ARM64 records portable extraction and smoke evidence
without claiming installer lifecycle qualification.
"""

import json
import re
import sys
from dataclasses import dataclass
from pathlib import Path

from artifacts import Upload, upload_set
from policy import ARCHES, FORMATS, require, week
from qualification_policy import (
    InstallerEvidence,
    PortableEvidence,
    TargetEvidence,
    require_delivery,
    validate_target,
)

COMMON_RECEIPT_KEYS = {
    "tag",
    "commit",
    "platform",
    "arch",
    "previous_tag",
    "delivery",
    "signature",
}
INSTALLER_RECEIPT_KEYS = COMMON_RECEIPT_KEYS | {
    "installed",
    "removed",
    "upgraded_from",
    "upgraded_to",
    "upgrade_succeeded",
    "pty_smoke",
    "installer",
}
PORTABLE_RECEIPT_KEYS = COMMON_RECEIPT_KEYS | {
    "extracted",
    "cleaned_up",
    "launch_succeeded",
    "pty_smoke",
    "package",
}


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


def _boolean(value: object, label: str) -> bool:
    """Keep failed observations intact and reject non-boolean JSON values."""
    if type(value) is not bool:
        raise ValueError(f"Qualification failed: {label} expected a boolean")
    return value


def _json_object(path: Path, label: str) -> dict[str, object]:
    """Read a unique-key JSON object and preserve its source on errors."""
    try:
        value = json.loads(
            path.read_text(encoding="utf-8"), object_pairs_hook=_unique_object
        )
    except (OSError, UnicodeDecodeError, json.JSONDecodeError) as error:
        raise ValueError(f"Invalid {label}: {path.name}") from error
    if type(value) is not dict:
        raise ValueError(f"Invalid {label}: expected an object")
    return value


def _signature(data: dict[str, object], label: str) -> tuple[str, str]:
    """Read the two signature fields without interpreting their contents."""
    signature = _object(
        data["signature"], {"state", "disclosure"}, f"{label} signature"
    )
    state = _string(signature["state"], f"{label} signature state")
    disclosure = _string(signature["disclosure"], f"{label} signature disclosure")
    return state, disclosure


def _package_fields(
    data: dict[str, object],
    key: str,
    label: str,
) -> tuple[str, str]:
    """Parse the named package fields without making claims about the upload."""
    package = _object(data[key], {"name", "sha256"}, f"{label} package")
    package_name = _string(package["name"], f"{label} package name")
    package_sha256 = _string(package["sha256"], f"{label} package SHA-256")
    return package_name, package_sha256


@dataclass(frozen=True)
class TargetReceipt:
    data: dict[str, object]
    platform: str
    arch: str
    delivery: str


def _parse_target_header(path: Path, tag: str, commit: str) -> TargetReceipt:
    """Parse and validate a receipt's identity before delivery-specific fields."""
    data = _json_object(path, "qualification receipt")
    receipt_tag = _string(data.get("tag"), f"{path.name} tag")
    receipt_commit = _string(data.get("commit"), f"{path.name} commit")
    platform = _string(data.get("platform"), f"{path.name} platform")
    arch = _string(data.get("arch"), f"{path.name} arch")
    receipt_delivery = _string(data.get("delivery"), f"{path.name} delivery")
    require(receipt_tag == tag, f"Wrong weekly tag: {path.name}")
    require(receipt_commit == commit, f"Wrong commit: {path.name}")
    require(platform in FORMATS and arch in ARCHES, f"Unsupported target: {path.name}")
    require(
        path.name == f"{platform}-{arch}.json", f"Wrong target filename: {path.name}"
    )
    return TargetReceipt(data, platform, arch, receipt_delivery)


def _delivery_schema(receipt: TargetReceipt) -> dict[str, object]:
    """Check delivery policy, then validate its exact installer or ZIP schema."""
    require_delivery(receipt.platform, receipt.arch, receipt.delivery)
    keys = (
        PORTABLE_RECEIPT_KEYS
        if receipt.delivery == "portable"
        else INSTALLER_RECEIPT_KEYS
    )
    return _object(receipt.data, keys, "qualification receipt")


def installed_version_order(platform: str, version: str) -> tuple[int, ...]:
    """Normalize observed installer versions without placing vendor syntax in policy.

    Example: a weekly RPM suffix ending in 20261228 orders after 20261221.

    Parameters
    ----------
    platform : str
        Target operating system in the weekly matrix.
    version : str
        Version reported by the installed application or package manager.

    Returns
    -------
    tuple[int, ...]
        Numeric ordering key for comparisons on the same platform.

    Raises
    ------
    ValueError
        The observed version cannot be ordered on this platform.
    """
    if platform == "linux":
        match = re.search(r"(?:^|[.~_-])(\d{8})$", version)
        require(match is not None, "Invalid weekly RPM version")
        value = match.group(1)
        return int(value[:4]), int(value[4:6]), int(value[6:])
    if platform == "windows":
        require(
            re.fullmatch(r"\d+\.\d+\.\d+(?:\.\d+)?", version), "Invalid MSI version"
        )
        fields = [int(value) for value in version.split(".")[:3]]
        return 2000 + fields[0], fields[1], fields[2]
    require(platform == "macos", f"Unsupported installer platform: {platform}")
    require(re.fullmatch(r"\d+\.\d+\.\d+", version), "Invalid bundle version")
    fields = [int(value) for value in version.split(".")]
    return 2000 + fields[0], fields[1], fields[2]


def _parse_observations(receipt: TargetReceipt, label: str) -> TargetEvidence:
    """Translate the delivery-specific JSON schema into a typed observation."""
    data = _delivery_schema(receipt)
    state, disclosure = _signature(data, label)
    previous = _string(data["previous_tag"], f"{label} previous_tag")
    smoke = _boolean(data["pty_smoke"], f"{label} PTY smoke")
    if receipt.delivery == "portable":
        name, digest = _package_fields(data, "package", label)
        return PortableEvidence(
            platform=receipt.platform,
            arch=receipt.arch,
            delivery=receipt.delivery,
            previous_tag=previous,
            extracted=_boolean(data["extracted"], f"{label} extraction"),
            cleaned_up=_boolean(data["cleaned_up"], f"{label} cleanup"),
            launch_succeeded=_boolean(data["launch_succeeded"], f"{label} launch"),
            pty_smoke=smoke,
            signature_state=state,
            disclosure=disclosure,
            package_name=name,
            package_sha256=digest,
        )
    name, digest = _package_fields(data, "installer", label)
    upgraded_from = _string(data["upgraded_from"], f"{label} upgraded_from")
    upgraded_to = _string(data["upgraded_to"], f"{label} upgraded_to")
    return InstallerEvidence(
        platform=receipt.platform,
        arch=receipt.arch,
        delivery=receipt.delivery,
        previous_tag=previous,
        upgraded_from=upgraded_from,
        upgraded_to=upgraded_to,
        version_order=(
            installed_version_order(receipt.platform, upgraded_from),
            installed_version_order(receipt.platform, upgraded_to),
        ),
        installed=_boolean(data["installed"], f"{label} installation"),
        removed=_boolean(data["removed"], f"{label} removal"),
        upgrade_succeeded=_boolean(data["upgrade_succeeded"], f"{label} upgrade"),
        pty_smoke=smoke,
        signature_state=state,
        disclosure=disclosure,
        installer_name=name,
        installer_sha256=digest,
    )


def _read_target(
    path: Path,
    tag: str,
    commit: str,
    package_hashes: dict[str, str],
) -> TargetEvidence:
    """Validate one installer or portable record against the uploaded package."""
    receipt = _parse_target_header(path, tag, commit)
    record = _parse_observations(receipt, path.name)
    name = (
        record.package_name
        if isinstance(record, PortableEvidence)
        else record.installer_name
    )
    validate_target(tag, record, package_hashes.get(name))
    return record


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
    """Validate all six target records and their exact uploaded package digests.

    Example: `validate_qualification(tag, sha, artifacts, evidence)` returns six
    target records or raises `ValueError` before publication can use the evidence.

    Parameters
    ----------
    tag : str
        Monday release identifier, for example weekly-2026-12-28.
    commit : str
        Full source revision shared by all target jobs.
    package_root : Path
        Directory containing downloaded package artefacts.
    evidence_root : Path
        Directory containing the six qualification records.

    Returns
    -------
    tuple[TargetEvidence, ...]
        Verified evidence for all six targets.

    Raises
    ------
    ValueError
        A receipt, digest or target lifecycle fails validation.
    """
    uploaded = _validated_upload_set(package_root, tag, commit)
    paths = _qualification_paths(evidence_root)
    return tuple(_read_target(path, tag, commit, uploaded.expected) for path in paths)


def main(arguments: list[str]) -> None:
    """Validate the weekly package and evidence directories from the CLI.

    Parameters
    ----------
    arguments : list[str]
        Tag, commit, downloaded package root and evidence directory.

    Raises
    ------
    ValueError
        A receipt or its target binding fails validation.
    SystemExit
        The argument count is incorrect.
    """
    if len(arguments) != 4:
        raise SystemExit(
            "usage: qualification.py <tag> <commit> <package-artifact-root> <evidence-dir>"
        )
    tag, commit, package_root, evidence_root = arguments
    records = validate_qualification(
        tag, commit, Path(package_root), Path(evidence_root)
    )
    print(f"Validated {len(records)} package qualification targets for {tag}")


if __name__ == "__main__":
    main(sys.argv[1:])
