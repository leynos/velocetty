"""Check an extracted weekly package and run its platform-specific PTY smoke test."""

import tempfile
from pathlib import Path

from native_packaging import extract_package, installer_architectures, run_command
from native_payload import verify_package_contents
from native_types import NativeContext, PackageArchitectureReader, PackageMetadataPorts


def run_package_smoke(binary: Path, context: "NativeContext") -> None:
    """Launch the checked package through Bun and wait for a PTY command."""
    prefix = ["xvfb-run", "-a"] if context.system == "linux" else []
    run_command(context.process, *prefix, "bun", "test/e2e/weekly-smoke.ts", binary)


def smoke(
    package: Path,
    context: "NativeContext",
    pkg_reader: PackageArchitectureReader | None = None,
) -> None:
    """Check a package and launch it except for Linux's installed-package trial."""
    with (
        tempfile.TemporaryDirectory() as folder,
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
