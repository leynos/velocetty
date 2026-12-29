"""Stage and extract weekly packages and query installer metadata on native hosts."""

import shutil
from collections.abc import Iterator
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
    """Run one checked command through the caller's process adapter.

    Parameters
    ----------
    process : ProcessRunner
        Adapter with the same command options as ``subprocess.run``.
    *args : str | Path
        Command name and arguments, in execution order.

    Returns
    -------
    None
        The command's result is intentionally discarded.

    Raises
    ------
    subprocess.CalledProcessError
        If the process exits with a non-zero status.
    subprocess.TimeoutExpired
        If the command exceeds the ten-minute timeout.
    OSError
        If the executable cannot be started.

    Examples
    --------
    ``run_command(process, "tar", "-tf", archive)`` checks a tar listing.

    """
    process(list(args), check=True, timeout=600)


def command_output(process: ProcessRunner, *args: str | Path) -> str:
    """Run a checked metadata query and return its trimmed standard output.

    Parameters
    ----------
    process : ProcessRunner
        Adapter with the same command options as ``subprocess.run``.
    *args : str | Path
        Command name and arguments, in execution order.

    Returns
    -------
    str
        Non-empty standard output with surrounding whitespace removed.

    Raises
    ------
    ValueError
        If the command produces empty output.
    subprocess.CalledProcessError
        If the process exits with a non-zero status.
    subprocess.TimeoutExpired
        If the command exceeds the ten-minute timeout.
    OSError
        If the executable cannot be started.

    Examples
    --------
    ``command_output(process, "rpm", "-qp", "--qf", "%{ARCH}", package)``
    returns the trimmed architecture label.

    """
    result = process(
        list(args), check=True, timeout=600, capture_output=True, text=True
    )
    output = result.stdout.strip()
    if not output:
        raise ValueError(f"Command returned no output: {args[0]}")
    return output


def package(dest: Path, context: NativeContext) -> None:
    """Copy or assemble one package from the native build tree.

    Parameters
    ----------
    dest : Path
        Destination file in the weekly output directory.
    context : NativeContext
        Native runner paths, target architecture and process adapter.

    Returns
    -------
    None
        The package is written to ``dest``.

    Raises
    ------
    OSError
        If the source or destination cannot be read or written.
    KeyError
        If a tarball target has no matching Linux build-tree mapping.
    ValueError
        If the build tree contains zero or multiple files with the required
        installer suffix.

    Examples
    --------
    ``package(Path("out/Velocetty.rpm"), context)`` writes the staged RPM.

    """
    if dest.name.endswith(".tar.gz"):
        build_tree = context.paths.dist / LINUX_BUILD_TREE[context.arch]
        run_command(context.process, "tar", "-czf", dest, "-C", build_tree, ".")
    else:
        (source,) = context.paths.dist.glob("*" + dest.suffix)
        shutil.copyfile(source, dest)


def stage_packages(tag: str, context: NativeContext) -> tuple[Path, ...]:
    """Create every package for one target without launching the binaries.

    Parameters
    ----------
    tag : str
        Weekly release tag used to name the package set.
    context : NativeContext
        Native runner paths, target architecture and process adapter.

    Returns
    -------
    tuple[Path, ...]
        Resolved paths to the staged packages, in package-name order.

    Raises
    ------
    FileExistsError
        If the weekly output directory already exists.
    OSError
        If package files cannot be created or copied.
    subprocess.CalledProcessError
        If assembling a tarball fails.
    subprocess.TimeoutExpired
        If tarball assembly exceeds the configured timeout.
    ValueError
        If the tag or target does not have a supported package matrix.

    Examples
    --------
    ``stage_packages(tag, context)`` returns paths sorted by package name.

    """
    out = context.paths.weekly
    out.mkdir(parents=True)
    packages = []
    for name in sorted(names(tag, context.system, context.arch)):
        destination = (out / name).resolve()
        package(destination, context)
        packages.append(destination)
    return tuple(packages)


@contextmanager
def extract_package(
    package: Path, folder: Path, process: ProcessRunner
) -> Iterator[Path]:
    """Extract a package into a folder for the duration of a context block.

    Parameters
    ----------
    package : Path
        Archive or installer to extract.
    folder : Path
        Destination directory for the extracted payload.
    process : ProcessRunner
        Adapter used for platform tools such as tar, rpm2cpio and msiexec.

    Yields
    ------
    Path
        The extraction directory, after the package has been unpacked.

    Raises
    ------
    subprocess.CalledProcessError
        If a platform extraction command fails.
    subprocess.TimeoutExpired
        If a platform extraction command exceeds the configured timeout.
    OSError
        If package files cannot be read or extracted.

    Examples
    --------
    ``with extract_package(archive, folder, process) as root`` exposes the
    extracted package root for verification.

    """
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
    """Read normalized architecture metadata from a supported installer.

    Parameters
    ----------
    package : Path
        Installer whose architecture declaration should be inspected.
    system : str
        Native target platform: ``linux``, ``windows`` or ``macos``.
    root : Path
        Extracted installer root, used by the macOS package reader.
    ports : PackageMetadataPorts
        Process adapter and optional macOS package metadata reader.

    Returns
    -------
    InstallerMetadata
        Declared canonical architectures, or ``None`` when this installer
        format does not expose architecture metadata.

    Raises
    ------
    ValueError
        If a metadata command returns an unsupported architecture or the
        macOS package reader is required but was not supplied.
    subprocess.CalledProcessError
        If a metadata command exits with a non-zero status.
    subprocess.TimeoutExpired
        If a metadata command exceeds the configured timeout.
    OSError
        If a metadata command cannot be started.

    Examples
    --------
    ``installer_architectures(rpm, "linux", root, ports)`` records the RPM
    architecture as a canonical label.

    """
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
