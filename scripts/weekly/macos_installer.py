"""Qualify a weekly PKG on a disposable GitHub-hosted macOS runner."""

import plistlib
import sys
import tempfile
from collections.abc import Mapping
from pathlib import Path
from typing import NamedTuple
from xml.etree import ElementTree

from native import (
    ProcessRunner,
    architecture,
    canonical_architecture,
    command_output,
    run_command,
)
from policy import desktop_version, previous_tag, require
from runner_facts import hosted_runner_policy, runner_facts

APP = Path("/Applications/Hyper.app")
RECEIPT = "co.zeit.hyper"


class MacPaths(NamedTuple):
    app: Path
    receipt: str


class MacPorts(NamedTuple):
    process: ProcessRunner
    paths: MacPaths
    uid: int
    host: "HostContext"
    tag: str


class HostContext(NamedTuple):
    system: str
    environment: Mapping[str, str]


def distribution_architectures(distribution: Path) -> frozenset[str] | None:
    """Read declared host architectures from one PKG Distribution document."""
    try:
        document = ElementTree.parse(distribution)
    except ElementTree.ParseError as error:
        raise ValueError(
            f"Invalid PKG Distribution metadata: {distribution}"
        ) from error
    values = tuple(
        element.attrib["hostArchitectures"]
        for element in document.iter()
        if "hostArchitectures" in element.attrib
    )
    if not values:
        return None
    return frozenset(
        canonical_architecture(label)
        for value in values
        for label in value.replace(",", " ").split()
    )


def pkg_architectures(root: Path) -> frozenset[str] | None:
    """Read optional architecture constraints from expanded PKG metadata."""
    documents = tuple(sorted(root.rglob("Distribution"), key=str))
    declarations = tuple(
        value
        for path in documents
        if (value := distribution_architectures(path)) is not None
    )
    declared = frozenset().union(*declarations) if declarations else None
    if declared == frozenset():
        raise ValueError("Empty PKG hostArchitectures field")
    return declared


def install(package: Path, ports: MacPorts) -> None:
    """Install one package; read-back validation is a separate query."""
    run_command(ports.process, "sudo", "installer", "-pkg", package, "-target", "/")


def read_back_version(tag: str, arch: str, ports: MacPorts) -> str:
    """Read the installed receipt and bundle version after one install."""
    command_output(ports.process, "pkgutil", "--pkg-info", ports.paths.receipt)
    app = ports.paths.app
    require(not app.is_symlink(), "Unexpected application link")
    info = plistlib.loads((app / "Contents/Info.plist").read_bytes())
    require(info["CFBundleIdentifier"] == ports.paths.receipt, "Wrong installed bundle")
    version = info["CFBundleShortVersionString"]
    require(version == desktop_version(tag), "Unexpected installed version")
    require(
        architecture(app / "Contents/MacOS/Hyper", "macos") == arch,
        "Wrong installed CPU",
    )
    return version


def signature(
    package: Path, process: ProcessRunner, environment: Mapping[str, str]
) -> dict[str, str]:
    """Record only a verified signature or an explicit unsigned status."""
    result = process(
        ["pkgutil", "--check-signature", package],
        capture_output=True,
        text=True,
        timeout=60,
        check=False,
        env={**environment, "LC_ALL": "C"},
    )
    if "Status: no signature" in result.stdout:
        return {"state": "unsigned", "disclosure": "Unsigned macOS installer."}
    result.check_returncode()
    require("Status: signed" in result.stdout, "Unknown PKG signature status")
    return {
        "state": "signed",
        "disclosure": "pkgutil verified the installer signature.",
    }


def _has_receipt(ports: MacPorts) -> bool:
    return (
        ports.paths.receipt
        in command_output(ports.process, "pkgutil", "--pkgs").splitlines()
    )


def _remove_install(ports: MacPorts) -> None:
    app = ports.paths.app
    if app.exists():
        with tempfile.TemporaryDirectory() as folder:
            destination = Path(folder) / app.name
            run_command(ports.process, "sudo", "mv", app, destination)
            run_command(ports.process, "sudo", "chown", "-R", str(ports.uid), folder)
    if _has_receipt(ports):
        run_command(ports.process, "sudo", "pkgutil", "--forget", ports.paths.receipt)


def qualify(
    previous: Path,
    current: Path,
    arch: str,
    ports: MacPorts,
) -> dict[str, object]:
    """Upgrade, smoke and remove one fresh application using injected ports."""
    hosted_runner_policy(
        "macos", runner_facts(ports.host.environment, ports.host.system, ports.uid)
    )
    require(
        not ports.paths.app.exists() and not ports.paths.app.is_symlink(),
        "Existing application",
    )
    require(not _has_receipt(ports), "Existing receipt")
    status = signature(current, ports.process, ports.host.environment)
    try:
        print("PKG trial: install previous", file=sys.stderr, flush=True)
        install(previous, ports)
        print("PKG trial: verify previous", file=sys.stderr, flush=True)
        old = read_back_version(previous_tag(ports.tag), arch, ports)
        print("PKG trial: upgrade", file=sys.stderr, flush=True)
        install(current, ports)
        print("PKG trial: verify upgrade", file=sys.stderr, flush=True)
        new = read_back_version(ports.tag, arch, ports)
        require(old != new, "Unchanged macOS bundle")
        print("PKG trial: check terminal", file=sys.stderr, flush=True)
        run_command(
            ports.process,
            "bun",
            "test/e2e/weekly-smoke.ts",
            ports.paths.app / "Contents/MacOS/Hyper",
        )
    finally:
        print("PKG trial: clean up", file=sys.stderr, flush=True)
        _remove_install(ports)
    require(not ports.paths.app.exists(), "Application still installed")
    require(not _has_receipt(ports), "Receipt retained")
    return {
        "upgraded_from": old,
        "upgraded_to": new,
        "installed": True,
        "removed": True,
        "upgrade_succeeded": True,
        "pty_smoke": True,
        "signature": status,
    }
