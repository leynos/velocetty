"""Decide whether typed installer or portable observations qualify the uploaded target."""

import re
from dataclasses import dataclass

from policy import delivery, names, package_suffix, previous_tag, require, week


@dataclass(frozen=True)
class InstallerEvidence:
    """The recorded install and upgrade observations for one native target."""

    platform: str
    arch: str
    delivery: str
    previous_tag: str
    upgraded_from: str
    upgraded_to: str
    version_order: tuple[tuple[int, ...], tuple[int, ...]]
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


def _expected_package(tag: str, platform: str, arch: str) -> str:
    """Select the one package whose native runner produced this receipt."""
    suffix = package_suffix(platform, arch)
    names_for_target = names(tag, platform, arch)
    matches = sorted(name for name in names_for_target if name.endswith(suffix))
    require(len(matches) == 1, f"No unique target package: {platform}-{arch}")
    return matches[0]


def require_delivery(platform: str, arch: str, reported: str) -> None:
    """For example, Windows Arm64 may only report portable delivery."""
    require(
        reported == delivery(platform, arch),
        f"Wrong delivery kind: {platform}-{arch}",
    )


def _check_installer(record: InstallerEvidence, label: str) -> tuple[str, str]:
    """Require a newer observed version and a changed installed identity."""
    require(record.delivery == "installer", f"Wrong delivery kind: {label}")
    require(bool(record.upgraded_from.strip()), f"Missing upgraded_from: {label}")
    require(bool(record.upgraded_to.strip()), f"Missing upgraded_to: {label}")
    previous, current = record.version_order
    require(previous and current, f"Missing version order: {label}")
    require(current > previous, f"Installed version is not newer: {label}")
    require(
        record.upgraded_to != record.upgraded_from,
        f"Installed identity did not change: {label}",
    )
    require(record.installed is True, f"Qualification failed: {label} installation")
    require(record.removed is True, f"Qualification failed: {label} removal")
    require(record.upgrade_succeeded is True, f"Qualification failed: {label} upgrade")
    return record.installer_name, record.installer_sha256


def _check_portable(record: PortableEvidence, label: str) -> tuple[str, str]:
    """A successful launch must also prove extraction and cleanup."""
    require(record.delivery == "portable", f"Wrong delivery kind: {label}")
    require(record.extracted is True, f"Qualification failed: {label} extraction")
    require(record.cleaned_up is True, f"Qualification failed: {label} cleanup")
    require(record.launch_succeeded is True, f"Qualification failed: {label} launch")
    return record.package_name, record.package_sha256


def validate_target(
    tag: str, record: TargetEvidence, uploaded_digest: str | None
) -> None:
    """Reject a target whose lifecycle, signature disclosure or upload binding is incomplete.

    Example: validate_target(tag, portable, digest) rejects a ZIP that failed to launch.

    Parameters
    ----------
    tag : str
        Monday release identifier, for example weekly-2026-12-28.
    record : TargetEvidence
        Target lifecycle and signature evidence.
    uploaded_digest : str | None
        Digest of the matching upload, or None when absent.

    Raises
    ------
    ValueError
        Evidence fails the delivery, lifecycle or digest policy.
    """
    label = f"{record.platform}-{record.arch}"
    require_delivery(record.platform, record.arch, record.delivery)
    require(
        record.previous_tag == previous_tag(tag),
        f"Expected the previous Monday tag: {label}",
    )
    require(record.pty_smoke is True, f"Qualification failed: {label} PTY smoke")
    require(
        record.signature_state in {"signed", "unsigned"},
        f"Invalid signature state: {label}",
    )
    require(bool(record.disclosure.strip()), f"Missing signature disclosure: {label}")
    if isinstance(record, InstallerEvidence):
        name, digest = _check_installer(record, label)
        previous, current = record.version_order
        previous_week = week(record.previous_tag)
        require(
            previous == (previous_week.year, previous_week.month, previous_week.day),
            f"Previous installed version differs from tag: {label}",
        )
        expected = week(tag)
        require(
            current == (expected.year, expected.month, expected.day),
            f"Current installed version differs from tag: {label}",
        )
    else:
        name, digest = _check_portable(record, label)
    require(
        name == _expected_package(tag, record.platform, record.arch),
        f"Wrong package for target: {label}",
    )
    require(re.fullmatch(r"[0-9a-f]{64}", digest), f"Invalid package SHA-256: {label}")
    require(uploaded_digest == digest, f"Package digest differs from upload: {label}")
