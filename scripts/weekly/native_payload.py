"""Verify extracted launchers, architectures, sandbox helpers and snapshot inputs."""

import os
from pathlib import Path

from artifacts import digest
from native_binary import architecture, has_native_header
from native_types import InstallerMetadata, NativeContext
from policy import require


def require_file(path: Path, permission: int) -> None:
    """Require an accessible file; ``require_file(binary, os.X_OK)`` checks a launcher.

    Parameters
    ----------
    path, permission : Path, int
        File path and access mask passed to :func:`os.access`.

    Returns
    -------
    None

    Raises
    ------
    ValueError
        If the path is not a file or lacks permission.

    """
    if not path.is_file() or not os.access(path, permission):
        raise ValueError(f"Missing or inaccessible Linux file: {path}")


def verify_launcher(entry: Path) -> None:
    """Check WSLg helpers; ``verify_launcher(entry)`` validates files beside the Linux launcher.

    Parameters
    ----------
    entry : Path
        Packaged ``hyper`` launcher path.

    Returns
    -------
    None

    Raises
    ------
    ValueError, OSError
        If a helper is missing, differs from the launcher or cannot be read.

    """
    helpers = entry.parent / "resources/bin"
    for name in ("hyper-launch", "hyper-start.mjs", "hyper-ozone.mjs"):
        require_file(helpers / name, os.R_OK)
    template = (helpers / "hyper-launch").read_bytes()
    if not template or entry.read_bytes() != template:
        raise ValueError(f"Unexpected Linux launcher: {entry}")


def linux_runtime(entry: Path) -> Path:
    """Resolve the ELF; ``linux_runtime(entry)`` follows a WSLg wrapper to its packaged runtime.

    Parameters
    ----------
    entry : Path
        Packaged Linux application entry point.

    Returns
    -------
    Path

    Raises
    ------
    ValueError, OSError
        If a file is not executable or the WSLg launcher does not match.

    """
    require_file(entry, os.X_OK)
    runtime = entry.with_name("hyper-electron")
    if not runtime.exists():
        return entry
    require_file(runtime, os.X_OK)
    verify_launcher(entry)
    return runtime


def check_architectures(paths: list[Path], system: str, arch: str) -> None:
    """Check every binary; ``check_architectures(paths, system, arch)`` enforces one target.

    Parameters
    ----------
    paths, system, arch : list[Path], str, str
        Native files, target platform and expected architecture.

    Returns
    -------
    None

    Raises
    ------
    ValueError, OSError
        If a file is invalid, has the wrong architecture or cannot be read.

    """
    for path in paths:
        if architecture(path, system) != arch:
            raise ValueError(f"Wrong architecture in {path}")


def native_payloads(root: Path, system: str) -> list[Path]:
    """Find native files; ``native_payloads(root, "linux")`` returns sorted ELF paths.

    Parameters
    ----------
    root, system : Path, str
        Extracted package root and platform signature to scan.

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
            for path in root.rglob("*")
            if path.is_file()
            and "prebuilds" not in path.parts
            and has_native_header(path, system)
        ),
        key=str,
    )


def require_linux_sandbox(root: Path) -> Path:
    """Find the helper; ``require_linux_sandbox(root)`` returns Chromium's sandbox binary.

    Parameters
    ----------
    root : Path
        Extracted Linux package root.

    Returns
    -------
    Path

    Raises
    ------
    ValueError, OSError
        If the package lacks one valid helper or it cannot be read.

    """
    helpers = sorted(root.rglob("chrome-sandbox"), key=str)
    if len(helpers) != 1 or not has_native_header(helpers[0], "linux"):
        raise ValueError("Missing or invalid packaged Chromium sandbox helper")
    return helpers[0]


def verify_snapshots(binary: Path, context: "NativeContext") -> None:
    """Check V8 blobs; ``verify_snapshots(binary, context)`` validates both snapshots.

    Parameters
    ----------
    binary, context : Path, NativeContext
        Application executable and target snapshot input paths.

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
        verify_blob(source / name, folder / name)


def verify_blob(source: Path, installed: Path) -> None:
    """Compare blobs; ``verify_blob(source, installed)`` accepts equal snapshots.

    Parameters
    ----------
    source, installed : Path
        Intended snapshot and packaged copy.

    Returns
    -------
    None

    Raises
    ------
    ValueError, OSError
        If a file is missing, empty, mismatched or unreadable.

    """
    if not source.is_file() or not installed.is_file():
        raise ValueError(f"Missing snapshot: {source} or {installed}")
    if not source.stat().st_size or digest(source) != digest(installed):
        raise ValueError(f"Unexpected snapshot: {installed}")


def packaged_binary(root: Path, system: str) -> Path:
    """Find the app entry; ``packaged_binary(root, "windows")`` returns ``Hyper.exe``.

    Parameters
    ----------
    root, system : Path, str
        Package root and platform selecting the executable name.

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
        for path in root.rglob(executable)
        if path.is_file() and path.parent.name != "bin"
    ]
    if len(candidates) != 1:
        raise ValueError("Expected one packaged application entry")
    return candidates[0]


def required_node_binaries(root: Path, system: str) -> list[Path]:
    """Find PTY and Bun files; Linux uses the ``bun`` executable name.

    Parameters
    ----------
    root, system : Path, str
        Package root and target platform; Windows uses ``bun.exe``.

    Returns
    -------
    list[Path]

    Raises
    ------
    ValueError
        If the package lacks a PTY module or Bun executable.

    """
    modules = [path for path in root.rglob("*.node") if "prebuilds" not in path.parts]
    helper_name = "bun.exe" if system == "windows" else "bun"
    helpers = list(root.rglob(helper_name))
    require(
        any(path.name in {"pty.node", "conpty.node"} for path in modules)
        and bool(helpers),
        "Incomplete native payload",
    )
    return [*modules, *helpers]


def resolve_runtime(
    root: Path, binary: Path, system: str, payloads: list[Path]
) -> Path:
    """Resolve Linux's ELF; other platforms return the supplied ``binary``.

    Parameters
    ----------
    root, binary, system, payloads : Path, Path, str, list[Path]
        Package root, app entry, target platform and discovered native files.

    Returns
    -------
    Path

    Raises
    ------
    ValueError, OSError
        If Linux's sandbox is missing, invalid or cannot be read.

    """
    if system != "linux":
        return binary
    if require_linux_sandbox(root) not in payloads:
        raise ValueError("Packaged Chromium sandbox helper is not a native binary")
    return linux_runtime(binary)


def verify_native_payload(root: Path, binary: Path, system: str, arch: str) -> None:
    """Check helpers; ``verify_native_payload`` enforces target architecture.

    Parameters
    ----------
    root, binary : Path
        Extracted package root and application entry point.
    system, arch : str
        Target platform and canonical architecture.

    Returns
    -------
    None

    Raises
    ------
    ValueError, KeyError, OSError
        If payload is incomplete, mismatched, unreadable or uses an unsupported
        platform.

    """
    required = required_node_binaries(root, system)
    payloads = native_payloads(root, system)
    runtime = resolve_runtime(root, binary, system, payloads)
    binaries = list(dict.fromkeys([runtime, *required, *payloads]))
    check_architectures(binaries, system, arch)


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
) -> Path:
    """Check contents; ``verify_package_contents`` returns the verified executable.

    Parameters
    ----------
    root, metadata : Path, InstallerMetadata
        Extracted package root and installer architecture declarations, if present.
    context : NativeContext
        Target platform, architecture and snapshot input paths.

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
    binary = packaged_binary(root, system)
    verify_native_payload(root, binary, system, arch)
    verify_snapshots(binary, context)
    return binary
