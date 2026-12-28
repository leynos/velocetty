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
from policy import (
    ARCHES,
    FORMATS,
    delivery,
    names,
    package_suffix,
    previous_tag,
    require,
    week,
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


@dataclass(frozen=True)
class InstallerEvidence:
    """The validated install and upgrade observations for one native target."""

    platform: str
    arch: str
    delivery: str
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


@dataclass(frozen=True)
class PortableEvidence:
    """The extracted ZIP launch and cleanup observations for one target."""

    platform: str
    arch: str
    delivery: str
    previous_tag: str
    extracted: bool
    cleaned_up: bool
    launch_succeeded: bool
    pty_smoke: bool
    signature_state: str
    disclosure: str
    package_name: str
    package_sha256: str


TargetEvidence = InstallerEvidence | PortableEvidence


@dataclass(frozen=True)
class PackageValidationContext:
    """Identity and digest index used to validate one uploaded package."""

    tag: str
    platform: str
    arch: str
    package_hashes: dict[str, str]
    label: str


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


def _expected_package(tag: str, platform: str, arch: str) -> str:
    """Select the one package whose native runner produced this receipt."""
    suffix = package_suffix(platform, arch)
    names_for_target = names(tag, platform, arch)
    matches = sorted(name for name in names_for_target if name.endswith(suffix))
    require(len(matches) == 1, f"No unique target package: {platform}-{arch}")
    return matches[0]


def _signature(data: dict[str, object], label: str) -> tuple[str, str]:
    """Require a disclosed signature state without adding a parallel field."""
    signature = _object(
        data["signature"], {"state", "disclosure"}, f"{label} signature"
    )
    state = _string(signature["state"], f"{label} signature state")
    require(state in {"signed", "unsigned"}, f"Invalid signature state: {label}")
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
    require(
        re.fullmatch(r"[0-9a-f]{64}", package_sha256),
        f"Invalid package SHA-256: {label}",
    )
    return package_name, package_sha256


def _match_uploaded_package(
    package_name: str, package_sha256: str, context: PackageValidationContext
) -> None:
    """Match parsed package identity and digest against the verified upload."""
    require(
        package_name == _expected_package(context.tag, context.platform, context.arch),
        f"Wrong package for target: {context.label}",
    )
    require(
        context.package_hashes.get(package_name) == f"sha256:{package_sha256}",
        f"Package digest differs from upload: {context.label}",
    )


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


def _delivery_schema(receipt: TargetReceipt, label: str) -> dict[str, object]:
    """Check delivery policy, then validate its exact installer or ZIP schema."""
    expected_delivery = delivery(receipt.platform, receipt.arch)
    require(receipt.delivery == expected_delivery, f"Wrong delivery kind: {label}")
    keys = (
        PORTABLE_RECEIPT_KEYS
        if receipt.delivery == "portable"
        else INSTALLER_RECEIPT_KEYS
    )
    return _object(receipt.data, keys, "qualification receipt")


def _read_target(
    path: Path,
    tag: str,
    commit: str,
    package_hashes: dict[str, str],
) -> TargetEvidence:
    """Validate one installer or portable record against the uploaded package."""
    receipt = _parse_target_header(path, tag, commit)
    data = _delivery_schema(receipt, path.name)
    platform, arch, receipt_delivery = (
        receipt.platform,
        receipt.arch,
        receipt.delivery,
    )

    receipt_previous_tag = _string(data["previous_tag"], f"{path.name} previous_tag")
    require(
        receipt_previous_tag == previous_tag(tag),
        f"Expected the previous Monday tag: {path.name}",
    )
    signature_state, disclosure = _signature(data, path.name)
    package_key = "package" if receipt_delivery == "portable" else "installer"
    package_name, package_sha256 = _package_fields(data, package_key, path.name)
    _match_uploaded_package(
        package_name,
        package_sha256,
        PackageValidationContext(tag, platform, arch, package_hashes, path.name),
    )
    pty_smoke = _true(data["pty_smoke"], f"{path.name} PTY smoke")
    if receipt_delivery == "portable":
        return PortableEvidence(
            platform,
            arch,
            receipt_delivery,
            receipt_previous_tag,
            _true(data["extracted"], f"{path.name} extraction"),
            _true(data["cleaned_up"], f"{path.name} cleanup"),
            _true(data["launch_succeeded"], f"{path.name} launch"),
            pty_smoke,
            signature_state,
            disclosure,
            package_name,
            package_sha256,
        )
    return InstallerEvidence(
        platform,
        arch,
        receipt_delivery,
        receipt_previous_tag,
        _string(data["upgraded_from"], f"{path.name} upgraded_from"),
        _true(data["installed"], f"{path.name} installation"),
        _true(data["removed"], f"{path.name} removal"),
        _true(data["upgrade_succeeded"], f"{path.name} upgrade"),
        pty_smoke,
        signature_state,
        disclosure,
        package_name,
        package_sha256,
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
    """Validate all six target records and their exact uploaded package digests.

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
    print(f"Validated {len(records)} package qualification targets for {tag}")


if __name__ == "__main__":
    main(sys.argv[1:])
