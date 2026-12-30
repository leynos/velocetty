"""Verify extracted launchers, architectures, sandbox helpers and snapshot inputs."""

from pathlib import Path
from typing import NamedTuple

import native_linux_payload as linux_payload
from native_artifact_reader import (
    FILESYSTEM_ARTIFACT_READER,
    ArtifactMetadata,
    ArtifactReader,
)
from native_binary import architecture, has_native_header
from native_types import InstallerMetadata, NativeContext
from policy import require


class PayloadCheck(NamedTuple):
    root: Path
    binary: Path
    system: str
    arch: str
    reader: ArtifactReader


# Keep these module-level names available to callers of native_payload.
linux_runtime = linux_payload.linux_runtime
require_file = linux_payload.require_file
require_linux_sandbox = linux_payload.require_linux_sandbox
verify_launcher = linux_payload.verify_launcher


def check_architectures(
    paths: list[Path],
    system: str,
    arch: str,
    reader: ArtifactReader = FILESYSTEM_ARTIFACT_READER,
) -> None:
    """Check that every native file matches the requested architecture.

    Example: ``check_architectures(paths, "linux", "x86_64")`` validates an
    x86_64 Linux payload.
    """
    for path in paths:
        if architecture(path, system, reader) != arch:
            raise ValueError(f"Wrong architecture in {path}")


def _scan_candidate(metadata: ArtifactMetadata, system: str) -> bool:
    # The Linux bundle ships real files. A macOS framework can contain links.
    return metadata.is_regular_file if system == "linux" else metadata.is_file


def native_payloads(
    root: Path,
    system: str,
    reader: ArtifactReader = FILESYSTEM_ARTIFACT_READER,
) -> list[Path]:
    """Find native files; ``native_payloads(root, "linux")`` returns sorted ELF paths.

    Parameters
    ----------
    root, system, reader : Path, str, ArtifactReader
        Package root, platform signature and injected artefact reader.

    Returns
    -------
    list[Path]

    Raises
    ------
    KeyError, OSError
        If ``system`` is unsupported or a candidate cannot be read.

    """
    return sorted(
        (
            path
            for path in reader.entries(root, "*")
            if (metadata := reader.metadata(path)) is not None
            and _scan_candidate(metadata, system)
            and "prebuilds" not in path.parts
            and has_native_header(path, system, reader)
        ),
        key=str,
    )


def verify_snapshots(
    binary: Path,
    context: "NativeContext",
    reader: ArtifactReader = FILESYSTEM_ARTIFACT_READER,
) -> None:
    """Check V8 blobs; ``verify_snapshots(binary, context)`` validates both snapshots.

    Parameters
    ----------
    binary, context, reader : Path, NativeContext, ArtifactReader
        Application executable, snapshot inputs and injected artefact reader.

    Returns
    -------
    None

    Raises
    ------
    KeyError, ValueError, OSError
        If target mapping or source and installed snapshot checks fail.

    """
    target = {"x86_64": "x64", "aarch64": "arm64"}[context.arch]
    source = context.paths.cache / target
    folder = binary.parent
    context_name = "v8_context_snapshot.bin"
    if context.system == "macos":
        suffix = "arm64" if target == "arm64" else context.arch
        context_name = f"v8_context_snapshot.{suffix}.bin"
        folder = (
            binary.parents[1]
            / "Frameworks/Electron Framework.framework/Versions/A/Resources"
        )
    elif target == "arm64":
        # The workflow skips both custom generation and copying on these hosts.
        source = context.paths.electron_dist
    for name in ("snapshot_blob.bin", context_name):
        verify_blob(source / name, folder / name, reader)


def _snapshot_metadata(
    source: Path, installed: Path, reader: ArtifactReader
) -> tuple[ArtifactMetadata, ArtifactMetadata]:
    source_metadata = reader.metadata(source)
    installed_metadata = reader.metadata(installed)
    if source_metadata is None or installed_metadata is None:
        raise ValueError(f"Missing snapshot: {source} or {installed}")
    if not source_metadata.is_file or not installed_metadata.is_file:
        raise ValueError(f"Missing snapshot: {source} or {installed}")
    return source_metadata, installed_metadata


def verify_blob(
    source: Path,
    installed: Path,
    reader: ArtifactReader = FILESYSTEM_ARTIFACT_READER,
) -> None:
    """Compare two nonempty snapshot files through the artefact reader.

    Example: ``verify_blob(source, installed)`` accepts identical snapshots.
    """
    source_metadata, _ = _snapshot_metadata(source, installed, reader)
    if not source_metadata.size or reader.digest(source) != reader.digest(installed):
        raise ValueError(f"Unexpected snapshot: {installed}")


def packaged_binary(
    root: Path,
    system: str,
    reader: ArtifactReader = FILESYSTEM_ARTIFACT_READER,
) -> Path:
    """Find the app entry; ``packaged_binary(root, "windows")`` returns ``Hyper.exe``.

    Parameters
    ----------
    root, system, reader : Path, str, ArtifactReader
        Package root, target platform and injected artefact reader.

    Returns
    -------
    Path

    Raises
    ------
    KeyError, ValueError
        If the platform is unsupported or the entry is not unique.

    """
    executable = {"linux": "hyper", "windows": "Hyper.exe", "macos": "Hyper"}[system]
    candidates = [
        path
        for path in reader.entries(root, executable)
        if (metadata := reader.metadata(path)) is not None
        and metadata.is_file
        and path.parent.name != "bin"
    ]
    if len(candidates) != 1:
        raise ValueError("Expected one packaged application entry")
    return candidates[0]


def required_node_binaries(
    root: Path,
    system: str,
    reader: ArtifactReader = FILESYSTEM_ARTIFACT_READER,
) -> list[Path]:
    """Find PTY and Bun files; Linux uses the ``bun`` executable name.

    Parameters
    ----------
    root, system, reader : Path, str, ArtifactReader
        Package root, target platform and injected reader; Windows uses ``bun.exe``.

    Returns
    -------
    list[Path]

    Raises
    ------
    ValueError
        If the package lacks a PTY module or Bun executable.

    """
    modules = [
        path for path in reader.entries(root, "*.node") if "prebuilds" not in path.parts
    ]
    helper_name = "bun.exe" if system == "windows" else "bun"
    helpers = list(reader.entries(root, helper_name))
    require(
        any(path.name in {"pty.node", "conpty.node"} for path in modules)
        and bool(helpers),
        "Incomplete native payload",
    )
    required = [*modules, *helpers]
    if system == "linux":
        linux_payload.require_native_helpers(required, reader)
    return required


def resolve_runtime(check: PayloadCheck, payloads: list[Path]) -> Path:
    """Resolve Linux's ELF; other platforms return the supplied ``binary``.

    Parameters
    ----------
    check : PayloadCheck
        Package paths, target and injected artefact reader.
    payloads : list[Path]
        Native files found in the extracted package.

    Returns
    -------
    Path

    Raises
    ------
    ValueError, OSError
        If Linux's sandbox is missing, invalid or cannot be read.

    """
    if check.system != "linux":
        return check.binary
    if require_linux_sandbox(check.root, check.reader) not in payloads:
        raise ValueError("Packaged Chromium sandbox helper is not a native binary")
    return linux_runtime(check.binary, check.reader)


def verify_native_payload(check: PayloadCheck) -> None:
    """Check helpers; ``verify_native_payload`` enforces target architecture.

    Parameters
    ----------
    check : PayloadCheck
        Extracted package, entry point, target platform and artefact reader.

    Returns
    -------
    None

    Raises
    ------
    ValueError, KeyError, OSError
        If payload is incomplete, mismatched, unreadable or uses an unsupported
        platform.

    """
    required = required_node_binaries(check.root, check.system, check.reader)
    payloads = native_payloads(check.root, check.system, check.reader)
    runtime = resolve_runtime(check, payloads)
    binaries = list(dict.fromkeys([runtime, *required, *payloads]))
    check_architectures(binaries, check.system, check.arch, check.reader)


def check_installer_target(metadata: InstallerMetadata, arch: str) -> None:
    """Check declarations; ``None`` metadata is accepted when a format omits it.

    Parameters
    ----------
    metadata, arch : InstallerMetadata, str
        Installer architecture declarations and expected canonical target.

    Returns
    -------
    None

    Raises
    ------
    ValueError
        If a present declaration excludes ``arch``.

    """
    declared = metadata.declared_architectures
    if declared is not None and arch not in declared:
        raise ValueError(f"Wrong installer architecture: {sorted(declared)} not {arch}")


def verify_package_contents(
    root: Path,
    metadata: InstallerMetadata,
    context: "NativeContext",
    reader: ArtifactReader = FILESYSTEM_ARTIFACT_READER,
) -> Path:
    """Check contents; ``verify_package_contents`` returns the verified executable.

    Parameters
    ----------
    root, metadata, context, reader : Path, InstallerMetadata, NativeContext, ArtifactReader
        Extracted package, installer declarations, target inputs and artefact reader.

    Returns
    -------
    Path

    Raises
    ------
    ValueError, KeyError, OSError
        If metadata, payload or snapshots fail validation or cannot be read.

    """
    system, arch = context.system, context.arch
    check_installer_target(metadata, arch)
    binary = packaged_binary(root, system, reader)
    verify_native_payload(PayloadCheck(root, binary, system, arch, reader))
    verify_snapshots(binary, context, reader)
    return binary
