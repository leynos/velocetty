"""Command-line reporting and receipt persistence for weekly installer trials."""

from __future__ import annotations

import json
import os
import platform
import subprocess
import sys
from collections.abc import Callable, Mapping
from pathlib import Path
from typing import NamedTuple, TypeVar

import native
from installer_trial import (
    PlatformTrial,
    TrialAdapters,
    TrialContext,
    TrialHost,
    TrialPaths,
    TrialRuntime,
    TrialTarget,
)
from policy import desktop_version, previous_tag, require

PortsT = TypeVar("PortsT")


class PlatformTrialContext(NamedTuple):
    target: TrialTarget
    host: TrialHost
    runtime: TrialRuntime
    root: Path


def print_versions(current: str) -> None:
    """Print the version identifiers for the current and preceding week.

    Parameters
    ----------
    current : str
        Valid Monday release tag, such as ``weekly-2026-12-28``.

    Returns
    -------
    None
        Prints ``PREVIOUS_WEEK``, ``PREVIOUS_VERSION`` and ``CURRENT_VERSION``
        assignments to standard output.

    Raises
    ------
    ValueError
        If *current* is not a supported weekly Monday tag.

    Examples
    --------
    >>> print_versions("weekly-2026-12-28")
    PREVIOUS_WEEK=weekly-2026-12-21
    PREVIOUS_VERSION=26.12.21
    CURRENT_VERSION=26.12.28
    """
    prior = previous_tag(current)
    print(f"PREVIOUS_WEEK={prior}")
    print(f"PREVIOUS_VERSION={desktop_version(prior)}")
    print(f"CURRENT_VERSION={desktop_version(current)}")


def run_qualification(
    context: TrialContext,
) -> tuple[Path, dict[str, object]]:
    """Return the expected receipt path and evidence from one hosted trial.

    Parameters
    ----------
    context : TrialContext
        Composed target, runner, package paths and platform adapters. The
        runner must satisfy the platform's disposable GitHub-hosted trial
        policy and the required previous and current packages must exist.

    Returns
    -------
    tuple[Path, dict[str, object]]
        The target-specific receipt path and evidence payload. The file is not
        written by this function.

    Raises
    ------
    ValueError
        If the host is ineligible, the package or trial is invalid, or a
        required qualification check fails.
    FileNotFoundError
        If either package artifact is missing.
    OSError
        If package metadata or the runner's filesystem cannot be read.

    Examples
    --------
    >>> receipt_path, evidence = run_qualification(context)
    >>> receipt_path.name
    'linux-x86_64.json'
    """
    from installer_trial import qualify

    evidence = qualify(context)
    receipt = context.paths.qualification / (
        f"{context.target.system}-{context.target.arch}.json"
    )
    return receipt, evidence


def write_receipt(path: Path, evidence: dict[str, object]) -> None:
    """Create parent directories and persist one completed trial receipt.

    Parameters
    ----------
    path : Path
        Destination JSON receipt path returned by :func:`run_qualification`.
    evidence : dict[str, object]
        Qualification observations to encode as JSON.

    Returns
    -------
    None
        The UTF-8 JSON document is written to *path*.

    Raises
    ------
    OSError
        If a parent directory cannot be created or the receipt cannot be
        written.
    TypeError
        If *evidence* contains a value that JSON cannot encode.

    Examples
    --------
    >>> write_receipt(Path("target/qualification/linux-x86_64.json"), {"pty_smoke": True})
    """
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(evidence), encoding="utf-8")


def _bind_trial(
    qualify: Callable[[Path, Path, str, PortsT], dict[str, object]], ports: PortsT
) -> PlatformTrial:
    return lambda previous, current, arch: qualify(previous, current, arch, ports)


def _unix_trial(
    context: PlatformTrialContext,
    linux_install_root: Path,
    macos_install_root: Path,
    stat_path: Callable[[Path], os.stat_result],
) -> PlatformTrial:
    system, host, runtime = context.target.system, context.host, context.runtime
    if host.uid is None:
        raise ValueError(f"Missing {system} runner user identity")
    if system == "linux":
        from linux_installer import HostContext, LinuxPaths, LinuxTrialPorts, qualify

        ports = LinuxTrialPorts(
            runtime.process,
            LinuxPaths(context.root / "dist", linux_install_root),
            stat_path,
            HostContext(host.host_system, host.uid, host.environment),
        )
    elif system == "macos":
        from macos_installer import HostContext, MacPaths, MacPorts, qualify

        ports = MacPorts(
            runtime.process,
            MacPaths(macos_install_root, "co.zeit.hyper"),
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


def platform_trials(
    context: PlatformTrialContext,
    linux_install_root: Path,
    macos_install_root: Path,
    stat_path: Callable[[Path], os.stat_result],
) -> Mapping[str, PlatformTrial]:
    """Compose the selected platform adapter from explicit host dependencies.

    Parameters
    ----------
    context : PlatformTrialContext
        Target, host identity, process runner and package root.
    linux_install_root : Path
        Destination used for the Linux Debian installation.
    macos_install_root : Path
        Application bundle path used by the macOS trial.
    stat_path : Callable[[Path], os.stat_result]
        Filesystem stat port used to verify the Linux sandbox helper.

    Returns
    -------
    Mapping[str, PlatformTrial]
        The adapter registered for the selected platform.

    Raises
    ------
    ValueError
        If the selected platform is unsupported or lacks a user identity.

    Examples
    --------
    >>> adapters = platform_trials(context, linux_root, macos_root, os.lstat)
    >>> context.target.system in adapters
    True
    """
    system = context.target.system
    if system in {"linux", "macos"}:
        adapter = _unix_trial(
            context, linux_install_root, macos_install_root, stat_path
        )
    elif system == "windows":
        adapter = _windows_trial(context)
    else:
        raise ValueError(f"Unsupported installer platform: {system}")
    return {system: adapter}


def _cli_host() -> TrialHost:
    """Read runner environment and host identity at the CLI boundary."""
    host_system = platform.system()
    uid = (
        os.geteuid()
        if host_system == "Linux"
        else os.getuid()
        if host_system == "Darwin"
        else None
    )
    return TrialHost(os.environ, host_system, uid)


def _cli_runtime(host: TrialHost) -> TrialRuntime:
    """Bind commit, machine and process adapters for one local invocation."""
    from native import Runner

    return TrialRuntime(
        Runner(host.environment["GITHUB_SHA"], platform.machine()), subprocess.run
    )


def _cli_context(target: TrialTarget) -> TrialContext:
    """Compose paths and platform adapters after the CLI selects a target."""
    from native import NativePaths

    host = _cli_host()
    runtime = _cli_runtime(host)
    root = Path.cwd()
    paths = TrialPaths(
        root / "target/previous",
        root / "target/weekly",
        root / "target/qualification",
        NativePaths(
            root / "cache",
            root / "dist",
            root / "target/weekly",
            root / "node_modules/electron/dist",
        ),
    )
    adapters = TrialAdapters(
        platform_trials(
            PlatformTrialContext(target, host, runtime, root),
            linux_install_root=Path("/opt/Hyper"),
            macos_install_root=Path("/Applications/Hyper.app"),
            stat_path=os.lstat,
        ),
        native.smoke,
    )
    return TrialContext(target, host, runtime, paths, adapters)


def main(
    arguments: list[str] | None = None,
    context: TrialContext | None = None,
) -> None:
    """Report weekly versions or persist evidence from one native trial.

    Parameters
    ----------
    arguments : list[str] or None, optional
        CLI words. Use ``["versions", WEEK]`` to print version assignments or
        ``[WEEK, SYSTEM, ARCH]`` to run one platform qualification. ``None``
        reads arguments from ``sys.argv``.
    context : TrialContext or None, optional
        Precomposed trial ports for callers and tests. When omitted, the CLI
        reads runner identity and artifacts from its GitHub Actions workspace.

    Returns
    -------
    None
        Version mode prints three assignments. Qualification mode writes one
        JSON receipt after a successful trial.

    Raises
    ------
    IndexError
        If version mode is missing its weekly tag.
    TypeError
        If qualification mode does not supply exactly three target values.
    ValueError
        If the target, context, hosted runner or qualification evidence is
        invalid.
    OSError
        If the receipt cannot be persisted.

    Examples
    --------
    >>> main(["versions", "weekly-2026-12-28"])
    PREVIOUS_WEEK=weekly-2026-12-21
    PREVIOUS_VERSION=26.12.21
    CURRENT_VERSION=26.12.28
    """
    arguments = sys.argv[1:] if arguments is None else arguments
    if arguments[0] == "versions":
        print_versions(arguments[1])
        return

    target = TrialTarget(*arguments)
    if context is None:
        context = _cli_context(target)
    require(context.target == target, "Qualification target differs from CLI arguments")
    receipt, evidence = run_qualification(context)
    write_receipt(receipt, evidence)


if __name__ == "__main__":
    main()
