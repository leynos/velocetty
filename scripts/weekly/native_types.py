"""Share explicit runtime and metadata ports across native qualification."""

import subprocess
from collections.abc import Callable
from pathlib import Path
from typing import NamedTuple

ProcessRunner = Callable[..., subprocess.CompletedProcess[str]]
# The macOS reader returns normalized architecture names, or None when absent.
PackageArchitectureReader = Callable[[Path], frozenset[str] | None]


class NativePaths(NamedTuple):
    """Filesystem locations needed to build and stage one native package set.

    Attributes
    ----------
    cache : Path
        Cached architecture-specific inputs such as Node snapshot blobs.
    dist : Path
        Electron Builder output containing installers and unpacked Linux trees.
    weekly : Path
        Destination directory for packages and the native qualification receipt.
    electron_dist : Path
        Electron distribution directory used when snapshot inputs are not
        regenerated on an ARM64 runner.

    """

    cache: Path
    dist: Path
    weekly: Path
    electron_dist: Path


class InstallerMetadata(NamedTuple):
    """Installer architecture declaration collected during extraction.

    Attributes
    ----------
    declared_architectures : frozenset[str] | None
        Canonical architecture names declared by the installer. ``None`` means
        that this package format does not expose architecture metadata.

    """

    declared_architectures: frozenset[str] | None


class PackageMetadataPorts(NamedTuple):
    """Adapters used to read installer metadata without process-global calls.

    Attributes
    ----------
    process : ProcessRunner
        Checked process runner for RPM, Debian and Windows Installer queries.
    pkg_reader : PackageArchitectureReader | None, default=None
        Reader for macOS ``.pkg`` metadata, required when inspecting that format.
        It is ignored for other packages; ``None`` means no reader was supplied.

    """

    process: ProcessRunner
    pkg_reader: PackageArchitectureReader | None = None


class Runner(NamedTuple):
    """Native build identity captured once at the CLI boundary.

    Attributes
    ----------
    commit : str
        Full source commit associated with the native package outputs.
    machine : str
        CPU name returned by the runner host, normalized before comparison.

    """

    commit: str
    machine: str


class NativeContext(NamedTuple):
    """Explicit target, filesystem and process inputs for native qualification.

    Attributes
    ----------
    system : str
        Target platform, such as ``linux``, ``windows`` or ``macos``.
    arch : str
        Canonical target architecture, either ``x86_64`` or ``aarch64``.
    identity : Runner
        Commit and host machine reported by the native build job.
    paths : NativePaths
        Cache, distribution and output locations used for this target.
    process : ProcessRunner
        Process adapter for checked metadata and package commands.

    """

    system: str
    arch: str
    identity: Runner
    paths: NativePaths
    process: ProcessRunner
