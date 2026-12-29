"""Validate parsed native installer and portable package evidence.

Example::

    python3 scripts/weekly/qualification.py weekly-2026-12-28 <commit> artifacts qualification-evidence

The validator confirms six parsed target records and ties each tested package
to the upload digests. Windows ARM64 records portable extraction and smoke
evidence without claiming installer lifecycle qualification.
"""

import re
import sys
from dataclasses import dataclass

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


def _parse_target_header(
    filename: str, data: dict[str, object], tag: str, commit: str
) -> TargetReceipt:
    """Parse a record's identity before its delivery-specific fields."""
    receipt_tag = _string(data.get("tag"), f"{filename} tag")
    receipt_commit = _string(data.get("commit"), f"{filename} commit")
    platform = _string(data.get("platform"), f"{filename} platform")
    arch = _string(data.get("arch"), f"{filename} arch")
    receipt_delivery = _string(data.get("delivery"), f"{filename} delivery")
    require(receipt_tag == tag, f"Wrong weekly tag: {filename}")
    require(receipt_commit == commit, f"Wrong commit: {filename}")
    require(platform in FORMATS and arch in ARCHES, f"Unsupported target: {filename}")
    require(filename == f"{platform}-{arch}.json", f"Wrong target filename: {filename}")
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


def parse_target_evidence(
    filename: str,
    data: dict[str, object],
    tag: str,
    commit: str,
) -> TargetEvidence:
    """Parse one already-loaded receipt into a typed target observation.

    Example: `parse_target_evidence(name, data, tag, sha)` returns typed
    installer or portable evidence bound to that target, tag and commit.

    Parameters
    ----------
    filename : str
        Receipt filename supplied by the file-reading adapter.
    data : dict[str, object]
        Parsed unique-key JSON object from that receipt.
    tag : str
        Monday release identifier shared by all targets.
    commit : str
        Full source revision shared by all target jobs.

    Returns
    -------
    TargetEvidence
        The validated, typed lifecycle observations from the receipt.

    Raises
    ------
    ValueError
        Receipt identity or delivery-specific fields are invalid.
    """
    receipt = _parse_target_header(filename, data, tag, commit)
    return _parse_observations(receipt, filename)


def validate_qualification(
    tag: str,
    commit: str,
    package_hashes: dict[str, str],
    records: tuple[TargetEvidence, ...],
) -> tuple[TargetEvidence, ...]:
    """Validate parsed target records and their exact uploaded package digests.

    Example: `validate_qualification(tag, sha, hashes, records)` returns six
    target records or raises before publication can use the evidence.

    Parameters
    ----------
    tag : str
        Monday release identifier, for example weekly-2026-12-28.
    commit : str
        Full source revision shared by all target jobs.
    package_hashes : dict[str, str]
        Package names and SHA-256 digests from the validated upload set.
    records : tuple[TargetEvidence, ...]
        Typed observations parsed from the six target receipts.

    Returns
    -------
    tuple[TargetEvidence, ...]
        Verified evidence for all six targets.

    Raises
    ------
    ValueError
        A receipt, digest or target lifecycle fails validation.
    """
    week(tag)
    require(re.fullmatch(r"[0-9a-f]{40}", commit), "Invalid commit")
    expected_targets = {(platform, arch) for platform in FORMATS for arch in ARCHES}
    actual_targets = {(record.platform, record.arch) for record in records}
    require(
        len(records) == len(expected_targets) and actual_targets == expected_targets,
        "Qualification evidence must contain exactly six target files",
    )
    for record in records:
        package_name = (
            record.package_name
            if isinstance(record, PortableEvidence)
            else record.installer_name
        )
        validate_target(tag, record, package_hashes.get(package_name))
    return tuple(sorted(records, key=lambda record: f"{record.platform}-{record.arch}"))


def main(arguments: list[str]) -> None:
    """Validate the weekly package and evidence directories from the CLI.

    Example: `main([tag, sha, "artifacts", "evidence"])` prints the count.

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
    from pathlib import Path

    from qualification_io import load_qualification_inputs

    package_hashes, parsed_records = load_qualification_inputs(
        tag, commit, Path(package_root), Path(evidence_root)
    )
    records = validate_qualification(tag, commit, package_hashes, parsed_records)
    print(f"Validated {len(records)} package qualification targets for {tag}")


if __name__ == "__main__":
    main(sys.argv[1:])
