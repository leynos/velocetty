"""Qualify a weekly PKG on a disposable GitHub-hosted macOS runner."""

import plistlib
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
from trial_io import TrialIO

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
    io: TrialIO = TrialIO()


class HostContext(NamedTuple):
    system: str
    environment: Mapping[str, str]


def distribution_architectures(distribution: Path) -> frozenset[str] | None:
    """Read canonical host architectures from a PKG Distribution document.

    Parameters
    ----------
    distribution : Path
        XML Distribution file from an expanded macOS PKG.

    Returns
    -------
    frozenset[str] or None
        Canonical architecture labels declared by ``hostArchitectures``.
        Returns ``None`` when the document has no architecture declaration.

    Raises
    ------
    ValueError
        If the XML is malformed or a declared architecture is unsupported.
    OSError
        If the Distribution file cannot be read.

    Examples
    --------
    >>> distribution_architectures(Path("Distribution"))
    None
    """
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
    """Collect architecture declarations from expanded PKG metadata.

    Parameters
    ----------
    root : Path
        Expanded package root in which to find ``Distribution`` documents.

    Returns
    -------
    frozenset[str] or None
        Union of declared canonical architectures, or ``None`` when no
        document declares a host architecture.

    Raises
    ------
    ValueError
        If any declaration is malformed, unsupported or explicitly empty.
    OSError
        If package metadata cannot be traversed or read.

    Examples
    --------
    >>> pkg_architectures(Path("target/expanded-pkg"))
    None
    """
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
    """Install one PKG through the injected macOS process adapter.

    Parameters
    ----------
    package : Path
        Previous or current weekly package to install.
    ports : MacPorts
        Host process adapter and configured application and receipt identities.

    Returns
    -------
    None
        Runs the system installer with ``sudo``. Installed state is checked
        separately by :func:`read_back_version`.

    Raises
    ------
    subprocess.CalledProcessError
        If the installer exits unsuccessfully.
    subprocess.TimeoutExpired
        If installation exceeds the process adapter's timeout.
    OSError
        If the installer or package cannot be accessed.

    Examples
    --------
    >>> install(Path("Velocetty-weekly-2026-12-28-macos-x86_64.pkg"), ports)
    """
    run_command(ports.process, "sudo", "installer", "-pkg", package, "-target", "/")


def read_back_version(tag: str, arch: str, ports: MacPorts) -> str:
    """Validate the installed receipt, bundle identity, version and CPU.

    Parameters
    ----------
    tag : str
        Weekly tag whose desktop version should be installed.
    arch : str
        Expected canonical CPU architecture, such as ``x86_64`` or ``aarch64``.
    ports : MacPorts
        Adapter with the receipt identifier, app path and checked process runner.

    Returns
    -------
    str
        ``CFBundleShortVersionString`` read from the installed app plist.

    Raises
    ------
    ValueError
        If the app path, receipt, bundle ID, version or architecture is wrong.
    OSError
        If the receipt query or installed plist cannot be read.
    plistlib.InvalidFileException
        If the installed plist is malformed.

    Examples
    --------
    >>> read_back_version("weekly-2026-12-28", "x86_64", ports)
    '26.12.28'
    """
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
    """Return a verified PKG signature state and user-facing disclosure.

    Parameters
    ----------
    package : Path
        Installer package whose signature should be inspected.
    process : ProcessRunner
        Adapter used for the ``pkgutil --check-signature`` command.
    environment : Mapping[str, str]
        Runner environment copied into the command with a stable locale.

    Returns
    -------
    dict[str, str]
        ``state`` is ``signed`` or ``unsigned``; ``disclosure`` describes the
        verification result without claiming an unsigned package is signed.

    Raises
    ------
    ValueError
        If pkgutil reports an unknown signature state.
    subprocess.CalledProcessError
        If signature verification exits unsuccessfully for a non-unsigned
        package.
    subprocess.TimeoutExpired
        If verification exceeds the process adapter's timeout.
    OSError
        If pkgutil or the installer package cannot be accessed.

    Examples
    --------
    >>> signature(Path("current.pkg"), process, environment)["state"]
    'unsigned'
    """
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
        with ports.io.workspace(None) as folder:
            destination = Path(folder) / app.name
            run_command(ports.process, "sudo", "mv", app, destination)
            run_command(ports.process, "sudo", "chown", "-R", str(ports.uid), folder)
    if _has_receipt(ports):
        run_command(ports.process, "sudo", "pkgutil", "--forget", ports.paths.receipt)


def _install_smoke_and_remove(
    previous: Path, current: Path, arch: str, ports: MacPorts
) -> tuple[str, str]:
    try:
        ports.io.report("PKG trial: install previous", None)
        install(previous, ports)
        ports.io.report("PKG trial: verify previous", None)
        old = read_back_version(previous_tag(ports.tag), arch, ports)
        ports.io.report("PKG trial: upgrade", None)
        install(current, ports)
        ports.io.report("PKG trial: verify upgrade", None)
        new = read_back_version(ports.tag, arch, ports)
        require(old != new, "Unchanged macOS bundle")
        ports.io.report("PKG trial: check terminal", None)
        run_command(
            ports.process,
            "bun",
            "test/e2e/weekly-smoke.ts",
            ports.paths.app / "Contents/MacOS/Hyper",
        )
    finally:
        ports.io.report("PKG trial: clean up", None)
        _remove_install(ports)
    require(not ports.paths.app.exists(), "Application still installed")
    require(not _has_receipt(ports), "Receipt retained")
    return old, new


def qualify(
    previous: Path,
    current: Path,
    arch: str,
    ports: MacPorts,
) -> dict[str, object]:
    """Qualify a PKG install, upgrade, terminal smoke and cleanup lifecycle.

    Parameters
    ----------
    previous : Path
        Previous-week PKG used as the initial installation.
    current : Path
        Current-week PKG installed as the upgrade.
    arch : str
        Expected canonical application architecture.
    ports : MacPorts
        Process, app/receipt paths, runner identity, tag and trial I/O adapters.

    Returns
    -------
    dict[str, object]
        Evidence for previous and current versions, install/removal and upgrade
        success, terminal PTY smoke, and signature state/disclosure.

    Raises
    ------
    ValueError
        If the runner, package identity, installed app, receipt or trial result
        fails qualification policy.
    subprocess.CalledProcessError
        If package installation, verification, cleanup or terminal smoke fails.
    subprocess.TimeoutExpired
        If a checked process exceeds its timeout.
    OSError
        If package metadata or installed application files cannot be accessed.

    Notes
    -----
    The trial requires a fresh, disposable GitHub-hosted macOS VM with matching
    host and ``RUNNER_OS`` values, GitHub Actions and CI identity variables,
    ``WEEKLY_INSTALL_TRIAL=true``, and no pre-existing app or package receipt.
    It installs both packages, runs the current app's weekly PTY smoke through
    Bun, and removes the app and receipt before returning.

    Examples
    --------
    >>> evidence = qualify(previous, current, "x86_64", ports)
    >>> evidence["upgrade_succeeded"]
    True
    """
    hosted_runner_policy(
        "macos", runner_facts(ports.host.environment, ports.host.system, ports.uid)
    )
    require(
        not ports.paths.app.exists() and not ports.paths.app.is_symlink(),
        "Existing application",
    )
    require(not _has_receipt(ports), "Existing receipt")
    status = signature(current, ports.process, ports.host.environment)
    old, new = _install_smoke_and_remove(previous, current, arch, ports)
    return {
        "upgraded_from": old,
        "upgraded_to": new,
        "installed": True,
        "removed": True,
        "upgrade_succeeded": True,
        "pty_smoke": True,
        "signature": status,
    }
