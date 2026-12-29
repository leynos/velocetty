"""Compose native staging and retain the interfaces used by installer trials and the CLI."""

from pathlib import Path

from artifacts import digest
from native_architecture import RUNNER_MACHINES, canonical_architecture
from native_binary import architecture
from native_packaging import (
    command_output,
    extract_package,
    installer_architectures,
    run_command,
    stage_packages,
)
from native_payload import (
    verify_package_contents,
    verify_snapshots,
)
from native_receipt import write_receipt
from native_smoke import smoke
from native_types import (
    InstallerMetadata,
    NativeContext,
    NativePaths,
    PackageArchitectureReader,
    PackageMetadataPorts,
    ProcessRunner,
    Runner,
)
from policy import (
    Package,
    require,
)

__all__ = [
    "InstallerMetadata",
    "NativeContext",
    "NativePaths",
    "PackageMetadataPorts",
    "ProcessRunner",
    "Runner",
    "architecture",
    "canonical_architecture",
    "command_output",
    "extract_package",
    "installer_architectures",
    "run_command",
    "smoke",
    "stage",
    "verify_package_contents",
    "verify_snapshots",
]


def smoke_staged(
    paths: tuple[Path, ...],
    context: NativeContext,
    pkg_reader: PackageArchitectureReader | None = None,
) -> tuple[Package, ...]:
    """Smoke every staged package and bind its digest to the native job."""
    receipts = []
    for path in paths:
        if pkg_reader is None:
            smoke(path, context)
        else:
            smoke(path, context, pkg_reader)
        receipts.append(
            Package(
                path.name,
                context.system,
                context.arch,
                context.identity.commit,
                digest(path),
                True,
            )
        )
    return tuple(receipts)


def stage(
    tag: str,
    context: NativeContext,
    pkg_reader: PackageArchitectureReader | None = None,
) -> Path:
    """Compose native packaging, smoke and receipt persistence in order."""
    machine = context.identity.machine.lower()
    require(machine in RUNNER_MACHINES.get(context.arch, ()), "Expected native runner")
    packages = stage_packages(tag, context)
    receipts = smoke_staged(packages, context, pkg_reader)
    return write_receipt(receipts, context)


if __name__ == "__main__":
    from native_cli import main

    main()
