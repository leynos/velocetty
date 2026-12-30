"""Validate Linux launcher wrappers and Chromium sandbox helpers."""

import os
from pathlib import Path

from native_artifact_reader import FILESYSTEM_ARTIFACT_READER, ArtifactReader
from native_binary import has_native_header


def require_file(
    path: Path,
    permission: int,
    reader: ArtifactReader = FILESYSTEM_ARTIFACT_READER,
) -> None:
    """Require a file readable or executable through the injected reader.

    Example: ``require_file(binary, os.X_OK)`` checks a launcher.
    """
    metadata = reader.metadata(path)
    if metadata is None or not metadata.is_regular_file:
        raise ValueError(f"Missing or inaccessible Linux file: {path}")
    if not reader.is_accessible(path, permission):
        raise ValueError(f"Missing or inaccessible Linux file: {path}")


def require_native_helpers(files: list[Path], reader: ArtifactReader) -> None:
    """Check that the Node modules and Bun are readable package files."""
    for binary in files:
        require_file(binary, os.R_OK, reader)


def verify_launcher(
    entry: Path, reader: ArtifactReader = FILESYSTEM_ARTIFACT_READER
) -> None:
    """Check WSLg helpers beside the packaged Linux launcher.

    Example: ``verify_launcher(entry)`` validates the wrapper and helper set.
    """
    helpers = entry.parent / "resources/bin"
    for name in ("hyper-launch", "hyper-start.mjs", "hyper-ozone.mjs"):
        require_file(helpers / name, os.R_OK, reader)
    template = reader.read_bytes(helpers / "hyper-launch")
    if not template or reader.read_bytes(entry) != template:
        raise ValueError(f"Unexpected Linux launcher: {entry}")


def linux_runtime(
    entry: Path, reader: ArtifactReader = FILESYSTEM_ARTIFACT_READER
) -> Path:
    """Resolve the packaged ELF behind a WSLg wrapper.

    Example: ``linux_runtime(entry)`` returns the validated runtime path.
    """
    require_file(entry, os.X_OK, reader)
    runtime = entry.with_name("hyper-electron")
    if not reader.exists(runtime):
        return entry
    require_file(runtime, os.X_OK, reader)
    verify_launcher(entry, reader)
    return runtime


def require_linux_sandbox(
    root: Path, reader: ArtifactReader = FILESYSTEM_ARTIFACT_READER
) -> Path:
    """Find the package's single native Chromium sandbox helper.

    Parameters
    ----------
    root, reader : Path, ArtifactReader
        Package root and injected artefact reader.

    Returns
    -------
    Path
        The unique native sandbox helper.

    Raises
    ------
    ValueError, OSError
        If the package lacks one valid helper or it cannot be read.

    Examples
    --------
    ``require_linux_sandbox(root)`` returns Chromium's sandbox binary.
    """
    helpers = sorted(reader.entries(root, "chrome-sandbox"), key=str)
    if len(helpers) != 1:
        raise ValueError("Missing or invalid packaged Chromium sandbox helper")
    require_file(helpers[0], os.R_OK, reader)
    if not has_native_header(helpers[0], "linux", reader):
        raise ValueError("Missing or invalid packaged Chromium sandbox helper")
    return helpers[0]
