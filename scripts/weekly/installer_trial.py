"""Generate native package evidence on a fresh GitHub-hosted machine."""

import os
from collections.abc import Callable, Mapping
from pathlib import Path
from typing import NamedTuple, TypeVar

import native
from artifacts import digest
from native import NativeContext, NativePaths, ProcessRunner, Runner
from policy import (
    delivery,
    names,
    package_suffix,
    previous_tag,
    require,
)
from runner_facts import hosted_runner_policy, runner_facts

PlatformTrial = Callable[[Path, Path, str], dict[str, object]]
PortableSmoke = Callable[[Path, NativeContext], None]
PortsT = TypeVar("PortsT")


class TrialPaths(NamedTuple):
    previous: Path
    weekly: Path
    qualification: Path
    native: NativePaths


class TrialTarget(NamedTuple):
    tag: str
    system: str
    arch: str


class TrialHost(NamedTuple):
    environment: Mapping[str, str]
    host_system: str
    uid: int | None


class TrialRuntime(NamedTuple):
    identity: Runner
    process: ProcessRunner


class TrialAdapters(NamedTuple):
    platform_trials: Mapping[str, PlatformTrial]
    portable_smoke: PortableSmoke


class TrialContext(NamedTuple):
    target: TrialTarget
    host: TrialHost
    runtime: TrialRuntime
    paths: TrialPaths
    adapters: TrialAdapters


class PortableTrialPorts(NamedTuple):
    identity: Runner
    paths: NativePaths
    process: ProcessRunner
    smoke: PortableSmoke


class ReceiptInput(NamedTuple):
    result: dict[str, object]
    tag: str
    previous_tag: str
    commit: str
    system: str
    arch: str
    package: Path
    checksum: str
    delivery: str


class PlatformTrialContext(NamedTuple):
    target: TrialTarget
    host: TrialHost
    runtime: TrialRuntime
    root: Path


def qualified_package(tag: str, system: str, arch: str, folder: Path) -> Path:
    """Locate the package artifact selected for one native qualification.

    Parameters
    ----------
    tag : str
        Monday weekly release tag.
    system : str
        Supported target platform: ``linux``, ``macos`` or ``windows``.
    arch : str
        Target architecture, such as ``x86_64`` or ``aarch64``.
    folder : Path
        Directory containing the target's uploaded package artifacts.

    Returns
    -------
    Path
        The unique installer or portable ZIP path matching the target.

    Raises
    ------
    ValueError
        If the target is unsupported or no unique expected artifact name
        matches its package suffix.

    Examples
    --------
    >>> qualified_package("weekly-2026-12-28", "linux", "x86_64", Path("target/weekly")).name
    'Velocetty-weekly-2026-12-28-linux-x86_64.rpm'
    """
    suffix = package_suffix(system, arch)
    (filename,) = (name for name in names(tag, system, arch) if name.endswith(suffix))
    return folder / filename


def _portable_trial(
    previous: Path,
    current: Path,
    arch: str,
    ports: PortableTrialPorts,
) -> dict[str, object]:
    """Extract and PTY-smoke both Windows ARM64 ZIPs without an install claim."""
    context = native.NativeContext(
        "windows", arch, ports.identity, ports.paths, ports.process
    )
    previous_digest = digest(previous)
    current_digest = digest(current)
    ports.smoke(previous, context)
    ports.smoke(current, context)
    require(digest(previous) == previous_digest, "Previous ZIP changed during smoke")
    require(digest(current) == current_digest, "Current ZIP changed during smoke")
    return {
        "delivery": "portable",
        "extracted": True,
        "cleaned_up": True,
        "launch_succeeded": True,
        "pty_smoke": True,
        "signature": {
            "state": "unsigned",
            "disclosure": "Portable ZIP is unsigned; no installer signature is present.",
        },
    }


def select_platform_trial(
    system: str, platform_trials: Mapping[str, PlatformTrial]
) -> PlatformTrial:
    """Return the platform adapter that runs a native installer lifecycle.

    Parameters
    ----------
    system : str
        Native target platform to qualify.
    platform_trials : Mapping[str, PlatformTrial]
        Trial adapters keyed by platform name.

    Returns
    -------
    PlatformTrial
        The adapter registered for *system*.

    Raises
    ------
    ValueError
        If no installer trial is registered for *system*.

    Examples
    --------
    >>> trial = select_platform_trial("linux", {"linux": lambda old, new, arch: {}})
    >>> callable(trial)
    True
    """
    require(system in platform_trials, f"No installer trial registered for {system}")
    return platform_trials[system]


def assemble_receipt(receipt: ReceiptInput) -> dict[str, object]:
    """Add target identity and package digest to completed trial evidence.

    Parameters
    ----------
    receipt : ReceiptInput
        Trial result, target identity, package path, checksum and delivery
        kind captured after native qualification succeeds.

    Returns
    -------
    dict[str, object]
        A JSON-ready evidence record with package or installer identity and
        the SHA-256 digest.

    Examples
    --------
    >>> receipt = ReceiptInput({}, "weekly-2026-12-28", "weekly-2026-12-21", "abc", "linux", "x86_64", Path("Hyper.rpm"), "digest", "installer")
    >>> assemble_receipt(receipt)["delivery"]
    'installer'
    """
    package_kind = "package" if receipt.delivery == "portable" else "installer"
    return {
        **receipt.result,
        "delivery": receipt.delivery,
        "tag": receipt.tag,
        "previous_tag": receipt.previous_tag,
        "commit": receipt.commit,
        "platform": receipt.system,
        "arch": receipt.arch,
        package_kind: {"name": receipt.package.name, "sha256": receipt.checksum},
    }


def _run_delivery_trial(
    context: TrialContext, old_path: Path, current_path: Path, delivery_kind: str
) -> dict[str, object]:
    target, _, runtime, paths, adapters = context
    _, system, arch = target
    return (
        _portable_trial(
            old_path,
            current_path,
            arch,
            PortableTrialPorts(
                runtime.identity,
                paths.native,
                runtime.process,
                adapters.portable_smoke,
            ),
        )
        if delivery_kind == "portable"
        else select_platform_trial(system, adapters.platform_trials)(
            old_path, current_path, arch
        )
    )


def qualify(context: TrialContext) -> dict[str, object]:
    """Run one target's hosted trial and return its qualification evidence.

    Parameters
    ----------
    context : TrialContext
        Target, runner identity, artifact directories and platform adapters.
        The runner must be a disposable GitHub-hosted VM with matching host
        and runner operating systems, ``CI`` and ``WEEKLY_INSTALL_TRIAL``
        enabled, and GitHub run identity variables present. Linux trials must
        run as an ordinary user rather than root.

    Returns
    -------
    dict[str, object]
        Evidence for the verified previous-to-current package trial, including
        target, commit, delivery kind, package digest and platform observations.
        The caller decides when to persist the receipt.

    Raises
    ------
    ValueError
        If the runner, target, package identity or trial result fails policy.
    FileNotFoundError
        If a required previous or current package artifact is absent.
    OSError
        If package artifacts or metadata cannot be read.

    Notes
    -----
    The environment must identify GitHub Actions and CI, set
    ``WEEKLY_RUNNER_ENVIRONMENT=github-hosted`` and
    ``WEEKLY_INSTALL_TRIAL=true``, provide ``RUNNER_OS``, and include
    ``GITHUB_RUN_ID``, ``GITHUB_WORKSPACE`` and ``RUNNER_TEMP``. Linux trials
    additionally require a non-root user.

    Examples
    --------
    >>> receipt = qualify(context)
    >>> receipt["commit"] == context.runtime.identity.commit
    True
    """
    target, host, runtime, paths, _ = context
    tag, system, arch = target
    hosted_runner_policy(
        system, runner_facts(host.environment, host.host_system, host.uid)
    )
    previous_tag_value = previous_tag(tag)
    old = qualified_package(previous_tag_value, system, arch, paths.previous)
    current = qualified_package(tag, system, arch, paths.weekly)
    old_path, current_path = old.resolve(strict=True), current.resolve(strict=True)
    checksum = digest(current_path)
    delivery_kind = delivery(system, arch)
    result = _run_delivery_trial(context, old_path, current_path, delivery_kind)
    require(checksum == digest(current_path), "Package changed during qualification")
    return assemble_receipt(
        ReceiptInput(
            result,
            tag,
            previous_tag_value,
            runtime.identity.commit,
            system,
            arch,
            current_path,
            checksum,
            delivery_kind,
        )
    )


def platform_trials(context: PlatformTrialContext) -> Mapping[str, PlatformTrial]:
    """Build platform adapters once at the CLI composition boundary.

    Parameters
    ----------
    context : PlatformTrialContext
        Target, host identity, process runner and package root.

    Returns
    -------
    Mapping[str, PlatformTrial]
        The one adapter registered for the selected platform.

    Raises
    ------
    ValueError
        If the selected platform is unsupported or lacks a user identity.

    Examples
    --------
    >>> adapters = platform_trials(context)
    >>> context.target.system in adapters
    True
    """
    adapters = {
        "linux": _unix_trial,
        "macos": _unix_trial,
        "windows": _windows_trial,
    }
    system = context.target.system
    adapter = adapters.get(system)
    if adapter is None:
        raise ValueError(f"Unsupported installer platform: {system}")
    return {system: adapter(context)}


def _bind_trial(
    qualify: Callable[[Path, Path, str, PortsT], dict[str, object]], ports: PortsT
) -> PlatformTrial:
    return lambda previous, current, arch: qualify(previous, current, arch, ports)


def _unix_trial(context: PlatformTrialContext) -> PlatformTrial:
    system, host, runtime = context.target.system, context.host, context.runtime
    if host.uid is None:
        raise ValueError(f"Missing {system} runner user identity")
    if system == "linux":
        from linux_installer import HostContext, LinuxPaths, LinuxTrialPorts, qualify

        ports = LinuxTrialPorts(
            runtime.process,
            LinuxPaths(context.root / "dist", Path("/opt/Hyper")),
            os.lstat,
            HostContext(host.host_system, host.uid, host.environment),
        )
    elif system == "macos":
        from macos_installer import HostContext, MacPaths, MacPorts, qualify

        ports = MacPorts(
            runtime.process,
            MacPaths(Path("/Applications/Hyper.app"), "co.zeit.hyper"),
            host.uid,
            HostContext(host.host_system, host.environment),
            context.target.tag,
        )
    else:
        raise ValueError(f"Unsupported Unix installer platform: {system}")
    return _bind_trial(qualify, ports)


def _windows_trial(context: PlatformTrialContext) -> PlatformTrial:
    from windows_installer import HostContext, qualify

    host = HostContext(
        context.host.host_system, context.host.environment, context.runtime.process
    )
    return _bind_trial(qualify, host)
