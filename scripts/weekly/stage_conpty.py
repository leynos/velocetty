"""Stage only the host architecture's ConPTY helpers for weekly packaging.

Electron Builder copies the whole node-pty package tree into the application.
The two bundled ConPTY architecture folders are valid upstream package data,
but the weekly native verifier correctly rejects a foreign PE in the archive.
This script moves that foreign folder under target/ so the original files can
be restored without weakening package verification.
"""

from __future__ import annotations

import argparse
import sys
from collections.abc import Sequence
from pathlib import Path

import native

ARCHITECTURES = {
    "x64": ("win10-x64", "x86_64"),
    "arm64": ("win10-arm64", "aarch64"),
}
REQUIRED_HELPERS = ("OpenConsole.exe", "conpty.dll")
PACKAGE_PATH = Path("dist/app/node_modules/node-pty/third_party/conpty")


def require_directory(path: Path, description: str) -> None:
    """Reject missing directories and symlinks before following package paths."""
    if path.is_symlink() or not path.is_dir():
        raise ValueError(f"Expected {description} directory: {path}")


def package_root(root: Path) -> Path:
    """Find the exact node-pty tree Electron Builder will package."""
    require_directory(root, "worktree")
    current = root
    for part in PACKAGE_PATH.parts:
        current = current / part
        require_directory(current, "packaged node-pty")
    return current


def version_directory(conpty_root: Path) -> Path:
    """Require one versioned ConPTY payload beneath node-pty."""
    entries = tuple(conpty_root.iterdir())
    if len(entries) != 1:
        raise ValueError(f"Expected one versioned ConPTY directory: {conpty_root}")
    version = entries[0]
    require_directory(version, "versioned ConPTY")
    return version


def require_regular_nonempty_file(helper: Path) -> None:
    """Reject missing, empty or symlinked native helper files."""
    if helper.is_symlink():
        raise ValueError(f"Missing or invalid ConPTY helper: {helper}")
    if not helper.is_file():
        raise ValueError(f"Missing or invalid ConPTY helper: {helper}")
    if helper.stat().st_size == 0:
        raise ValueError(f"Missing or invalid ConPTY helper: {helper}")


def validate_helper_file(helper: Path, expected_arch: str) -> None:
    """Check that a regular ConPTY helper has its declared PE target."""
    require_regular_nonempty_file(helper)
    if native.architecture(helper, "windows") != expected_arch:
        raise ValueError(f"Wrong architecture in ConPTY helper: {helper}")


def validate_helper_directory(path: Path, expected_arch: str) -> None:
    """Check the complete native helper pair against its declared PE target."""
    require_directory(path, "ConPTY architecture")
    actual_names = tuple(sorted(entry.name for entry in path.iterdir()))
    if actual_names != tuple(sorted(REQUIRED_HELPERS)):
        raise ValueError(f"Unexpected ConPTY helper files in {path}")

    for name in REQUIRED_HELPERS:
        validate_helper_file(path / name, expected_arch)


def require_directory_if_present(path: Path, description: str) -> None:
    """Reject occupied quarantine path components that are not directories."""
    if path.exists() or path.is_symlink():
        require_directory(path, description)


def verify_staged_layout(host: Path, foreign: Path, destination: Path) -> None:
    """Ensure the package retains only the selected helper directory."""
    if not host.is_dir():
        raise ValueError(f"Missing host ConPTY directory: {host}")
    if foreign.exists():
        raise ValueError(f"Foreign ConPTY directory remains in package: {foreign}")
    if not destination.is_dir():
        raise ValueError(f"Missing quarantined ConPTY directory: {destination}")


def quarantine_directory(root: Path, version: str, foreign_name: str) -> Path:
    """Return a non-existing, worktree-local destination outside dist/app."""
    target = root / "target"
    require_directory_if_present(target, "target")

    quarantine = target / "conpty-excluded"
    version_parent = quarantine / version
    require_directory_if_present(quarantine, "ConPTY quarantine")
    require_directory_if_present(version_parent, "ConPTY quarantine")

    destination = version_parent / foreign_name
    if destination.exists() or destination.is_symlink():
        raise ValueError(f"ConPTY quarantine destination already exists: {destination}")
    return destination


def stage_conpty(arch: str, root: Path) -> Path:
    """Move the other architecture's helpers outside the packaged app tree.

    Example: `stage_conpty("x64", Path.cwd())` retains `win10-x64` under
    `dist/app` and moves `win10-arm64` to `target/conpty-excluded/<version>`.

    Parameters
    ----------
    arch : str
        Electron Builder target, x64 or arm64.
    root : Path
        Worktree containing the staged Electron application.

    Returns
    -------
    Path
        Directory containing the quarantined foreign helpers.

    Raises
    ------
    ValueError
        The target, layout or a helper executable is invalid.
    OSError
        The quarantine directory cannot be created or populated.
    """
    host_name, host_arch, foreign_name, foreign_arch = architecture_layout(arch)

    root = Path(root)
    conpty_root = package_root(root)
    version_path = version_directory(conpty_root)
    version = version_path.name
    host_path = version_path / host_name
    foreign_path = version_path / foreign_name

    validate_helper_directory(host_path, host_arch)
    validate_helper_directory(foreign_path, foreign_arch)
    destination = quarantine_directory(root, version, foreign_name)

    destination.parent.mkdir(parents=True, exist_ok=True)
    foreign_path.rename(destination)

    verify_staged_layout(host_path, foreign_path, destination)
    validate_helper_directory(host_path, host_arch)
    validate_helper_directory(destination, foreign_arch)
    return destination


def architecture_layout(arch: str) -> tuple[str, str, str, str]:
    """Resolve the host and foreign helper names and native machine labels."""
    try:
        host_name, host_arch = ARCHITECTURES[arch]
    except KeyError as error:
        raise ValueError(f"Unsupported Windows architecture: {arch}") from error
    foreign_name, foreign_arch = next(
        value for key, value in ARCHITECTURES.items() if key != arch
    )
    return host_name, host_arch, foreign_name, foreign_arch


def main(argv: Sequence[str] | None = None) -> int:
    """Stage the selected Windows architecture and print the reversible move."""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("arch", choices=tuple(ARCHITECTURES))
    arguments = parser.parse_args(argv)
    root = Path(__file__).resolve().parents[2]
    try:
        destination = stage_conpty(arguments.arch, root)
    except (OSError, ValueError) as error:
        parser.exit(1, f"stage_conpty: {error}\n")
    print(f"Moved foreign ConPTY helpers to {destination}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
