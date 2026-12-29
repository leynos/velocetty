"""Verify extracted launchers, architectures, sandbox helpers and snapshot inputs."""

import os
from pathlib import Path

from artifacts import digest
from native_binary import architecture, has_native_header
from native_types import InstallerMetadata, NativeContext
from policy import architecture_labels, require


def require_file(path: Path, permission: int) -> None:
    """Reject directories and inaccessible payload files before launching Electron."""
    if not path.is_file() or not os.access(path, permission):
        raise ValueError(f"Missing or inaccessible Linux file: {path}")


def verify_launcher(entry: Path) -> None:
    """Check the native launcher and the modules loaded only on WSLg."""
    helpers = entry.parent / "resources/bin"
    for name in ("hyper-launch", "hyper-start.mjs", "hyper-ozone.mjs"):
        require_file(helpers / name, os.R_OK)
    template = (helpers / "hyper-launch").read_bytes()
    if not template or entry.read_bytes() != template:
        raise ValueError(f"Unexpected Linux launcher: {entry}")


def linux_runtime(entry: Path) -> Path:
    """Find the ELF behind hyper. A WSLg launcher must match its packaged copy."""
    require_file(entry, os.X_OK)
    runtime = entry.with_name("hyper-electron")
    if not runtime.exists():
        return entry
    require_file(runtime, os.X_OK)
    verify_launcher(entry)
    return runtime


def check_architectures(paths: list[Path], system: str, arch: str) -> None:
    """Check the runtime, PTY and helper executables against the same target."""
    for path in paths:
        if architecture(path, system) != arch:
            raise ValueError(f"Wrong architecture in {path}")


def native_payloads(root: Path, system: str) -> list[Path]:
    """Find packaged native helpers and libraries outside inactive prebuilds."""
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
    """Require the Chromium sandbox helper that Linux packaging promises to ship."""
    helpers = sorted(root.rglob("chrome-sandbox"), key=str)
    if len(helpers) != 1 or not has_native_header(helpers[0], "linux"):
        raise ValueError("Missing or invalid packaged Chromium sandbox helper")
    return helpers[0]


def verify_snapshots(binary: Path, context: "NativeContext") -> None:
    """Compare both packaged blobs with this native job's intended inputs."""
    target = architecture_labels(context.arch).snapshot_cache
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
    """A missing, empty or stale snapshot cannot qualify a package."""
    if not source.is_file() or not installed.is_file():
        raise ValueError(f"Missing snapshot: {source} or {installed}")
    if not source.stat().st_size or digest(source) != digest(installed):
        raise ValueError(f"Unexpected snapshot: {installed}")


def packaged_binary(root: Path, system: str) -> Path:
    """Find the single launch entry while excluding the separate CLI helper."""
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
    """Require the PTY and Bun even when their headers cannot be identified."""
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
    """Resolve the Linux wrapper only after confirming the sandbox is in the scan."""
    if system != "linux":
        return binary
    if require_linux_sandbox(root) not in payloads:
        raise ValueError("Packaged Chromium sandbox helper is not a native binary")
    return linux_runtime(binary)


def verify_native_payload(root: Path, binary: Path, system: str, arch: str) -> None:
    """Check helper completeness, Linux sandbox presence and native headers."""
    required = required_node_binaries(root, system)
    payloads = native_payloads(root, system)
    runtime = resolve_runtime(root, binary, system, payloads)
    binaries = list(dict.fromkeys([runtime, *required, *payloads]))
    check_architectures(binaries, system, arch)


def check_installer_target(metadata: InstallerMetadata, arch: str) -> None:
    """Reject installer metadata that disagrees with the requested architecture."""
    declared = metadata.declared_architectures
    if declared is not None and arch not in declared:
        raise ValueError(f"Wrong installer architecture: {sorted(declared)} not {arch}")


def verify_package_contents(
    root: Path,
    metadata: InstallerMetadata,
    context: "NativeContext",
) -> Path:
    """Validate extracted payloads, metadata, sandbox and snapshots without launching."""
    system, arch = context.system, context.arch
    check_installer_target(metadata, arch)
    binary = packaged_binary(root, system)
    verify_native_payload(root, binary, system, arch)
    verify_snapshots(binary, context)
    return binary
