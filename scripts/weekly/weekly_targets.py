"""Name supported weekly targets and validate their package matrices."""

import re
from datetime import date, timedelta
from itertools import product

FORMATS = {"linux": ("tar.gz", "rpm"), "windows": ("msi", "zip"), "macos": ("pkg",)}


ARCHES = ("x86_64", "aarch64")


def require(condition: object, message: str) -> None:
    """Require a truthy condition; a regex match object is valid evidence.

    Parameters
    ----------
    condition : object
        Any value evaluated by Python truthiness.
    message : str
        Error message to use when the condition is false.

    Raises
    ------
    ValueError
        If ``condition`` is false.
    """
    if not condition:
        raise ValueError(message)


def week(tag: str) -> date:
    """Parse an exact Monday tag such as ``weekly-2026-12-21``.

    Parameters
    ----------
    tag : str
        Weekly release tag with no suffix.

    Returns
    -------
    date
        The Monday represented by ``tag``.

    Raises
    ------
    ValueError
        If the tag is malformed or does not represent a Monday.
    """
    require(re.fullmatch(r"weekly-\d{4}-\d{2}-\d{2}", tag), "Invalid weekly tag")
    day = date.fromisoformat(tag[7:])
    require(day.weekday() == 0, "Expected a Monday")
    return day


def previous_tag(tag: str) -> str:
    """Return the prior Monday tag; ``weekly-2026-12-21`` maps to ``weekly-2026-12-14``.

    Parameters
    ----------
    tag : str
        Exact weekly tag for a Monday.

    Returns
    -------
    str
        Tag for the Monday seven days before ``tag``.

    Raises
    ------
    ValueError
        If ``tag`` is malformed or does not represent a Monday.
    """
    return f"weekly-{week(tag) - timedelta(days=7)}"


def desktop_version(tag: str) -> str:
    """Encode a weekly date as three package version fields, e.g. ``26.12.21``.

    Parameters
    ----------
    tag : str
        Exact weekly tag for a Monday.

    Returns
    -------
    str
        Year, month and day with the year offset from 2000.

    Raises
    ------
    ValueError
        If the tag is invalid or its year is outside the installer range.
    """
    day = week(tag)
    require(2000 <= day.year < 2100, "Outside the weekly installer version range")
    return f"{day.year - 2000}.{day.month}.{day.day}"


def delivery(platform: str, arch: str) -> str:
    """Select delivery; Windows ``aarch64`` uses a portable archive.

    Parameters
    ----------
    platform : str
        Supported target platform.
    arch : str
        Supported target architecture.

    Returns
    -------
    str
        ``"portable"`` for Windows ``aarch64``; otherwise ``"installer"``.

    Raises
    ------
    ValueError
        If the platform or architecture is unsupported.
    """
    formats = formats_for_target(platform, arch)
    return "portable" if platform == "windows" and "msi" not in formats else "installer"


def package_suffix(platform: str, arch: str) -> str:
    """Select the package suffix; Windows ``aarch64`` uses ``.zip``.

    Parameters
    ----------
    platform : str
        Supported target platform.
    arch : str
        Supported target architecture.

    Returns
    -------
    str
        Suffix of the package used for native qualification.

    Raises
    ------
    ValueError
        If the platform or architecture is unsupported.
    """
    formats_for_target(platform, arch)
    if platform == "linux":
        return ".rpm"
    if platform == "macos":
        return ".pkg"
    return ".zip" if delivery(platform, arch) == "portable" else ".msi"


def formats_for_target(platform: str, arch: str) -> tuple[str, ...]:
    """Return formats for one target; Windows ``aarch64`` supports only ``zip``.

    Parameters
    ----------
    platform : str
        Supported target platform.
    arch : str
        Supported target architecture.

    Returns
    -------
    tuple[str, ...]
        Formats accepted for the target.

    Raises
    ------
    ValueError
        If the platform or architecture is unsupported.
    """
    require(platform in FORMATS, f"Unsupported platform: {platform}")
    require(arch in ARCHES, "Unsupported architecture")
    if platform == "windows" and arch == "aarch64":
        return ("zip",)
    return FORMATS[platform]


def names(tag: str, platform: str, arch: str) -> set[str]:
    """Return the names for one target, e.g. the weekly Linux RPM and tarball.

    Parameters
    ----------
    tag : str
        Exact weekly tag for a Monday.
    platform : str
        Supported target platform.
    arch : str
        Supported target architecture.

    Returns
    -------
    set[str]
        Exact package filenames for the target.

    Raises
    ------
    ValueError
        If the tag, platform or architecture is invalid.
    """
    week(tag)
    return {
        f"Velocetty-{tag}-{platform}-{arch}.{extension}"
        for extension in formats_for_target(platform, arch)
    }


def expected_packages(tag: str) -> set[str]:
    """Return nine current package names for a valid weekly tag.

    Parameters
    ----------
    tag : str
        Exact weekly tag for a Monday.

    Returns
    -------
    set[str]
        Current package filenames across all supported targets.

    Raises
    ------
    ValueError
        If ``tag`` is malformed or does not represent a Monday.
    """
    return set().union(*(names(tag, os, arch) for os, arch in product(FORMATS, ARCHES)))


def legacy_expected_packages(tag: str) -> set[str]:
    """Return the former ten-package matrix, including the retired ARM MSI.

    Parameters
    ----------
    tag : str
        Exact weekly tag for a Monday.

    Returns
    -------
    set[str]
        Historical package filenames accepted for existing releases.

    Raises
    ------
    ValueError
        If ``tag`` is malformed or does not represent a Monday.
    """
    arm_msi = f"Velocetty-{tag}-windows-aarch64.msi"
    return expected_packages(tag) | {arm_msi}
