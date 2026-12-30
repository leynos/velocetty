"""Check an extracted weekly package and run its platform-specific PTY smoke test."""

import tempfile
from collections.abc import Callable
from contextlib import AbstractContextManager
from pathlib import Path

from native_packaging import extract_package, installer_architectures, run_command
from native_payload import verify_package_contents
from native_types import NativeContext, PackageArchitectureReader, PackageMetadataPorts


def run_package_smoke(binary: Path, context: "NativeContext") -> None:
    """Launch a qualified package through Bun and run the PTY smoke test.

    Parameters
    ----------
    binary : Path
        Verified application executable from the extracted package.
    context : NativeContext
        Target platform and checked process adapter.

    Returns
    -------
    None
        Successful completion means the PTY smoke command exited successfully.

    Raises
    ------
    subprocess.CalledProcessError
        If the PTY smoke command exits unsuccessfully.
    subprocess.TimeoutExpired
        If the process adapter's configured timeout expires.
    OSError
        If ``bun`` or ``xvfb-run`` cannot be started.

    Examples
    --------
    ``run_package_smoke(binary, context)`` runs the packaged PTY smoke case.

    """
    prefix = ["xvfb-run", "-a"] if context.system == "linux" else []
    run_command(context.process, *prefix, "bun", "test/e2e/weekly-smoke.ts", binary)


def smoke(
    package: Path,
    context: "NativeContext",
    pkg_reader: PackageArchitectureReader | None = None,
    workspace: Callable[[], AbstractContextManager[str]] = tempfile.TemporaryDirectory,
) -> None:
    """Verify an extracted package and run its applicable native smoke test.

    Parameters
    ----------
    package : Path
        Installer or portable archive to extract and qualify.
    context : NativeContext
        Target platform, architecture, paths and checked process adapter.
    workspace : Callable
        Creates a disposable extraction directory for this package.
    pkg_reader : PackageArchitectureReader | None, default=None
        Optional macOS package reader for declared architecture metadata.

    Returns
    -------
    None
        The package is accepted only after metadata, payload and snapshot checks;
        non-Linux targets also complete the PTY smoke command.

    Raises
    ------
    ValueError
        If installer metadata, packaged files, architectures or snapshots fail
        qualification.
    subprocess.CalledProcessError
        If extraction, metadata inspection or a PTY smoke command fails.
    subprocess.TimeoutExpired
        If a checked process exceeds its configured timeout.
    OSError
        If an installer or extracted payload cannot be accessed.

    Examples
    --------
    ``smoke(package, context)`` verifies the payload before its native trial.

    """
    with (
        workspace() as folder,
        extract_package(package, Path(folder), context.process) as root,
    ):
        metadata = installer_architectures(
            package,
            context.system,
            root,
            PackageMetadataPorts(context.process, pkg_reader),
        )
        binary = verify_package_contents(root, metadata, context)
        if context.system != "linux":
            run_package_smoke(binary, context)
