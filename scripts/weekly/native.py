"""Run on a disposable native runner. Verify extracted application binaries and smoke each package."""

import json
import os
import platform
import shutil
import struct
import subprocess
import sys
import tempfile
from contextlib import contextmanager
from dataclasses import asdict, dataclass
from pathlib import Path

from artifacts import digest
from policy import Package, names

# Both the portable archive and nFPM must consume the same native builder tree.
LINUX_STAGE = {
    "x86_64": "dist/linux-unpacked",
    "aarch64": "dist/linux-arm64-unpacked",
}


def run(*args):
    """Stop the native job on a failed installation or shell probe."""
    subprocess.run(args, check=True, timeout=600)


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
def extracted(package: Path, folder: Path):
    """Unpack portable files or stage the installer payload on the native runner."""
    if package.name.endswith(".tar.gz"):
        run("tar", "-xzf", package, "-C", folder)
    elif package.suffix == ".rpm":
        run(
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
        run("msiexec", "/a", package, "/qn", f"TARGETDIR={folder}")
    else:
        run("pkgutil", "--expand-full", package, folder / "expanded")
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


def verify_snapshots(binary: Path, system: str, arch: str) -> None:
    """Compare both packaged blobs with this native job's intended inputs."""
    target = {"x86_64": "x64", "aarch64": "arm64"}[arch]
    source = Path("cache", target)
    folder = binary.parent
    context = "v8_context_snapshot.bin"
    if system == "macos":
        suffix = "arm64" if target == "arm64" else arch
        context = f"v8_context_snapshot.{suffix}.bin"
        folder = (
            binary.parents[1]
            / "Frameworks/Electron Framework.framework/Versions/A/Resources"
        )
    elif target == "arm64":
        # The workflow skips both custom generation and copying on these hosts.
        source = Path("node_modules/electron/dist")
    for name in ("snapshot_blob.bin", context):
        verify_blob(source / name, folder / name)


def verify_blob(source: Path, installed: Path) -> None:
    """A missing, empty or stale snapshot cannot qualify a package."""
    if not source.is_file() or not installed.is_file():
        raise ValueError(f"Missing snapshot: {source} or {installed}")
    if not source.stat().st_size or digest(source) != digest(installed):
        raise ValueError(f"Unexpected snapshot: {installed}")


def smoke(package: Path, system: str, arch: str):
    """Check each executable architecture and wait for an actual terminal command."""
    executable = {"linux": "hyper", "windows": "Hyper.exe", "macos": "Hyper"}[system]
    with (
        tempfile.TemporaryDirectory() as folder,
        extracted(package, Path(folder)) as root,
    ):
        binaries = [
            p for p in root.rglob(executable) if p.is_file() and p.parent.name != "bin"
        ]
        (binary,) = binaries
        modules = [p for p in root.rglob("*.node") if "prebuilds" not in p.parts]
        helpers = list(root.rglob("bun.exe" if system == "windows" else "bun"))
        if (
            not any(p.name in {"pty.node", "conpty.node"} for p in modules)
            or not helpers
        ):
            raise ValueError("Incomplete native payload")
        runtime = linux_runtime(binary) if system == "linux" else binary
        check_architectures([runtime, *modules, *helpers], system, arch)
        verify_snapshots(binary, system, arch)
        prefix = ["xvfb-run", "-a"] if system == "linux" else []
        run(*prefix, "bun", "test/e2e/weekly-smoke.ts", binary)


@dataclass(frozen=True)
class Runner:
    """Native build inputs read once at the CLI boundary."""

    commit: str
    machine: str


def package(dest: Path, arch: str):
    """Stage one installer or archive from the native build tree."""
    if dest.name.endswith(".tar.gz"):
        run("tar", "-czf", dest, "-C", LINUX_STAGE[arch], ".")
    else:
        (source,) = Path("dist").glob("*" + dest.suffix)
        shutil.copyfile(source, dest)


def write_receipts(path: Path, packages: list[Package]):
    """Persist receipts only after every format passes smoke."""
    path.write_text(json.dumps([asdict(item) for item in packages]), encoding="utf-8")


def stage(tag: str, system: str, arch: str, runner: Runner):
    """Stage the two native formats on Linux or Windows, or the macOS installer."""
    if (
        runner.machine.lower()
        not in {"x86_64": ("amd64", "x86_64"), "aarch64": ("arm64", "aarch64")}[arch]
    ):
        raise ValueError("Expected native runner")
    out = Path("target/weekly")
    out.mkdir(parents=True)
    receipts = []
    for name in sorted(names(tag, system, arch)):
        dest = (out / name).resolve()
        package(dest, arch)
        smoke(dest, system, arch)
        receipts.append(Package(name, system, arch, runner.commit, digest(dest), True))
    write_receipts(out / f"{system}-{arch}.json", receipts)


if __name__ == "__main__":
    stage(*sys.argv[1:], runner=Runner(os.environ["GITHUB_SHA"], platform.machine()))
