"""Run on a disposable native runner. Verify extracted application binaries and smoke each package."""

import json
import os
import platform
import shutil
import struct
import subprocess
import sys
import tempfile
from collections.abc import Callable
from contextlib import contextmanager
from dataclasses import asdict
from pathlib import Path
from typing import NamedTuple

from artifacts import digest
from policy import Package, names, require

ProcessRunner = Callable[..., subprocess.CompletedProcess[str]]


class NativePaths(NamedTuple):
    cache: Path
    dist: Path
    weekly: Path
    electron_dist: Path


class InstallerMetadata(NamedTuple):
    declared_architectures: frozenset[str] | None


def run_command(process: ProcessRunner, *args: str | Path) -> None:
    """Run one checked command through the caller's process adapter."""
    process(list(args), check=True, timeout=600)


def command_output(process: ProcessRunner, *args: str | Path) -> str:
    """Capture one checked metadata query through the caller's process adapter."""
    result = process(
        list(args), check=True, timeout=600, capture_output=True, text=True
    )
    output = result.stdout.strip()
    if not output:
        raise ValueError(f"Command returned no output: {args[0]}")
    return output


def architecture(path: Path, system: str) -> str:
    """Reject unknown machine codes and truncated headers consistently."""
    try:
        return decode_header(path, system)
    except (KeyError, struct.error) as error:
        raise ValueError(f"Invalid executable architecture: {path}") from error


def decode_header(path: Path, system: str) -> str:
    """Decode the machine field of a thin Electron, Bun or native PTY binary."""
    with path.open("rb") as stream:
        header = stream.read(64)
        if system == "linux" and header[:6] == b"\x7fELF\x02\x01":
            return {62: "x86_64", 183: "aarch64"}[
                struct.unpack_from("<H", header, 18)[0]
            ]
        if system == "macos" and header[:4] == b"\xcf\xfa\xed\xfe":
            return {0x1000007: "x86_64", 0x100000C: "aarch64"}[
                struct.unpack_from("<I", header, 4)[0]
            ]
        if system == "windows" and header[:2] == b"MZ":
            return windows_architecture(stream, header)
    raise ValueError(f"Invalid executable {path}")


def windows_architecture(stream, header: bytes) -> str:
    """Check the PE signature before interpreting its machine field."""
    stream.seek(struct.unpack_from("<I", header, 60)[0])
    if stream.read(4) != b"PE\0\0":
        raise ValueError("Missing PE header")
    return {0x8664: "x86_64", 0xAA64: "aarch64"}[
        int.from_bytes(stream.read(2), "little")
    ]


@contextmanager
def extract_package(package: Path, folder: Path, process: ProcessRunner):
    """Unpack portable files or stage the installer payload on the native runner."""
    if package.name.endswith(".tar.gz"):
        run_command(process, "tar", "-xzf", package, "-C", folder)
    elif package.suffix == ".rpm":
        run_command(
            process,
            "bash",
            "-eo",
            "pipefail",
            "-c",
            'cd "$1" && rpm2cpio "$2" > archive.cpio && cpio -idm < archive.cpio',
            "extract",
            folder,
            package,
        )
    elif package.suffix == ".zip":
        shutil.unpack_archive(package, folder)
    elif package.suffix == ".msi":
        run_command(process, "msiexec", "/a", package, "/qn", f"TARGETDIR={folder}")
    else:
        run_command(process, "pkgutil", "--expand-full", package, folder / "expanded")
    yield folder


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


def has_native_header(path: Path, system: str) -> bool:
    """Identify a native executable or library by its platform file signature."""
    signature = {
        "linux": b"\x7fELF",
        "macos": b"\xcf\xfa\xed\xfe",
        "windows": b"MZ",
    }[system]
    with path.open("rb") as stream:
        return stream.read(len(signature)) == signature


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


def canonical_architecture(value: str) -> str:
    """Map installer-specific architecture labels to the weekly CPU names."""
    label = value.strip().split(";", 1)[0].lower()
    try:
        return {
            "x86_64": "x86_64",
            "amd64": "x86_64",
            "x64": "x86_64",
            "intel64": "x86_64",
            "aarch64": "aarch64",
            "arm64": "aarch64",
        }[label]
    except KeyError as error:
        raise ValueError(f"Unsupported installer architecture: {value}") from error


def installer_architectures(
    package: Path, system: str, root: Path, process: ProcessRunner
) -> InstallerMetadata:
    """Read named installer metadata without printing from the verification unit."""
    suffix = package.suffix.lower()
    if system == "linux" and suffix in {".rpm", ".deb"}:
        query = {
            ".rpm": ("rpm", "-qp", "--qf", "%{ARCH}", package),
            ".deb": ("dpkg-deb", "-f", package, "Architecture"),
        }[suffix]
        value = command_output(process, *query)
        return InstallerMetadata(frozenset({canonical_architecture(value)}))
    if system == "windows" and suffix == ".msi":
        path = str(package).replace("'", "''")
        script = f"$i=New-Object -ComObject WindowsInstaller.Installer; $d=$i.OpenDatabase('{path}',0); $s=$d.SummaryInformation(0); Write-Output $s.Property(7)"
        value = command_output(
            process,
            "powershell.exe",
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            script,
        )
        return InstallerMetadata(frozenset({canonical_architecture(value)}))
    if system == "macos" and suffix == ".pkg":
        from macos_installer import pkg_architectures

        return InstallerMetadata(pkg_architectures(root))
    return InstallerMetadata(None)


def require_linux_sandbox(root: Path) -> Path:
    """Require the Chromium sandbox helper that Linux packaging promises to ship."""
    helpers = sorted(root.rglob("chrome-sandbox"), key=str)
    if len(helpers) != 1 or not has_native_header(helpers[0], "linux"):
        raise ValueError("Missing or invalid packaged Chromium sandbox helper")
    return helpers[0]


def verify_snapshots(binary: Path, context: "NativeContext") -> None:
    """Compare both packaged blobs with this native job's intended inputs."""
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


def verify_native_payload(root: Path, binary: Path, system: str, arch: str) -> None:
    """Check helper completeness, Linux sandbox presence and native headers."""
    modules = [path for path in root.rglob("*.node") if "prebuilds" not in path.parts]
    helper_name = "bun.exe" if system == "windows" else "bun"
    helpers = list(root.rglob(helper_name))
    require(
        any(path.name in {"pty.node", "conpty.node"} for path in modules)
        and bool(helpers),
        "Incomplete native payload",
    )
    runtime = linux_runtime(binary) if system == "linux" else binary
    payloads = native_payloads(root, system)
    if system == "linux" and require_linux_sandbox(root) not in payloads:
        raise ValueError("Packaged Chromium sandbox helper is not a native binary")
    check_architectures(
        list(dict.fromkeys([runtime, *modules, *helpers, *payloads])), system, arch
    )


def verify_package_contents(
    root: Path,
    metadata: InstallerMetadata,
    context: "NativeContext",
) -> Path:
    """Validate extracted payloads, metadata, sandbox and snapshots without launching."""
    system, arch = context.system, context.arch
    declared = metadata.declared_architectures
    if declared is not None and arch not in declared:
        raise ValueError(f"Wrong installer architecture: {sorted(declared)} not {arch}")
    binary = packaged_binary(root, system)
    verify_native_payload(root, binary, system, arch)
    verify_snapshots(binary, context)
    return binary


def run_package_smoke(binary: Path, context: "NativeContext") -> None:
    """Launch the checked package through Bun and wait for a PTY command."""
    prefix = ["xvfb-run", "-a"] if context.system == "linux" else []
    run_command(context.process, *prefix, "bun", "test/e2e/weekly-smoke.ts", binary)


def smoke(package: Path, context: "NativeContext") -> None:
    """Check a package and launch it except for Linux's installed-package trial."""
    with (
        tempfile.TemporaryDirectory() as folder,
        extract_package(package, Path(folder), context.process) as root,
    ):
        metadata = installer_architectures(
            package, context.system, root, context.process
        )
        binary = verify_package_contents(root, metadata, context)
        if context.system != "linux":
            run_package_smoke(binary, context)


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


def package(dest: Path, context: NativeContext):
    """Stage one installer or archive from the native build tree."""
    if dest.name.endswith(".tar.gz"):
        build_tree = (
            context.paths.dist
            / {
                "x86_64": "linux-unpacked",
                "aarch64": "linux-arm64-unpacked",
            }[context.arch]
        )
        run_command(context.process, "tar", "-czf", dest, "-C", build_tree, ".")
    else:
        (source,) = context.paths.dist.glob("*" + dest.suffix)
        shutil.copyfile(source, dest)


def stage(tag: str, context: NativeContext):
    """Stage the two native formats on Linux or Windows, or the macOS installer."""
    if (
        context.identity.machine.lower()
        not in {"x86_64": ("amd64", "x86_64"), "aarch64": ("arm64", "aarch64")}[
            context.arch
        ]
    ):
        raise ValueError("Expected native runner")
    out = context.paths.weekly
    out.mkdir(parents=True)
    receipts = []
    for name in sorted(names(tag, context.system, context.arch)):
        dest = (out / name).resolve()
        package(dest, context)
        smoke(dest, context)
        receipts.append(
            Package(
                name,
                context.system,
                context.arch,
                context.identity.commit,
                digest(dest),
                True,
            )
        )
    (out / f"{context.system}-{context.arch}.json").write_text(
        json.dumps([asdict(item) for item in receipts]), encoding="utf-8"
    )


if __name__ == "__main__":
    root = Path.cwd()
    paths = NativePaths(
        root / "cache",
        root / "dist",
        root / "target/weekly",
        root / "node_modules/electron/dist",
    )
    system, arch = sys.argv[2:4]
    context = NativeContext(
        system,
        arch,
        Runner(os.environ["GITHUB_SHA"], platform.machine()),
        paths,
        subprocess.run,
    )
    stage(sys.argv[1], context)
