"""Stage and extract weekly packages and query installer metadata on native hosts."""

import shutil
from contextlib import contextmanager
from pathlib import Path

from native_architecture import canonical_architecture
from native_types import (
    InstallerMetadata,
    NativeContext,
    PackageMetadataPorts,
    ProcessRunner,
)
from policy import names, require

LINUX_BUILD_TREE = {"x86_64": "linux-unpacked", "aarch64": "linux-arm64-unpacked"}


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


def package(dest: Path, context: NativeContext):
    """Stage one installer or archive from the native build tree."""
    if dest.name.endswith(".tar.gz"):
        build_tree = context.paths.dist / LINUX_BUILD_TREE[context.arch]
        run_command(context.process, "tar", "-czf", dest, "-C", build_tree, ".")
    else:
        (source,) = context.paths.dist.glob("*" + dest.suffix)
        shutil.copyfile(source, dest)


def stage_packages(tag: str, context: NativeContext) -> tuple[Path, ...]:
    """Build every package for one native target without launching it."""
    out = context.paths.weekly
    out.mkdir(parents=True)
    packages = []
    for name in sorted(names(tag, context.system, context.arch)):
        destination = (out / name).resolve()
        package(destination, context)
        packages.append(destination)
    return tuple(packages)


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


def installer_architectures(
    package: Path,
    system: str,
    root: Path,
    ports: PackageMetadataPorts,
) -> InstallerMetadata:
    """Read named installer metadata without printing from the verification unit."""
    suffix = package.suffix.lower()
    if system == "linux" and suffix in {".rpm", ".deb"}:
        query = {
            ".rpm": ("rpm", "-qp", "--qf", "%{ARCH}", package),
            ".deb": ("dpkg-deb", "-f", package, "Architecture"),
        }[suffix]
        value = command_output(ports.process, *query)
        return InstallerMetadata(frozenset({canonical_architecture(value)}))
    if system == "windows" and suffix == ".msi":
        path = str(package).replace("'", "''")
        script = f"$i=New-Object -ComObject WindowsInstaller.Installer; $d=$i.OpenDatabase('{path}',0); $s=$d.SummaryInformation(0); Write-Output $s.Property(7)"
        value = command_output(
            ports.process,
            "powershell.exe",
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            script,
        )
        return InstallerMetadata(frozenset({canonical_architecture(value)}))
    if system == "macos" and suffix == ".pkg":
        require(ports.pkg_reader is not None, "Missing macOS PKG metadata reader")
        return InstallerMetadata(ports.pkg_reader(root))
    return InstallerMetadata(None)
