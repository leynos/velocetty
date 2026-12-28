"""Share explicit runtime and metadata ports across native qualification."""

import subprocess
from collections.abc import Callable
from pathlib import Path
from typing import NamedTuple

ProcessRunner = Callable[..., subprocess.CompletedProcess[str]]
PackageArchitectureReader = Callable[[Path], frozenset[str] | None]


class NativePaths(NamedTuple):
    cache: Path
    dist: Path
    weekly: Path
    electron_dist: Path


class InstallerMetadata(NamedTuple):
    declared_architectures: frozenset[str] | None


class PackageMetadataPorts(NamedTuple):
    process: ProcessRunner
    pkg_reader: PackageArchitectureReader | None = None


class Runner(NamedTuple):
    """Native build inputs read once at the CLI boundary."""

    commit: str
    machine: str


class NativeContext(NamedTuple):
    system: str
    arch: str
    identity: Runner
    paths: NativePaths
    process: ProcessRunner
