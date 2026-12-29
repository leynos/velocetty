"""Command-line reporting and receipt persistence for weekly installer trials."""

from __future__ import annotations

import json
import os
import platform
import subprocess
import sys
from pathlib import Path
from typing import TYPE_CHECKING

import native
from policy import desktop_version, previous_tag, require

if TYPE_CHECKING:
    from installer_trial import TrialContext, TrialHost, TrialRuntime, TrialTarget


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


def _cli_host() -> TrialHost:
    """Read runner environment and host identity at the CLI boundary."""
    from installer_trial import TrialHost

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
    from installer_trial import TrialRuntime
    from native import Runner

    return TrialRuntime(
        Runner(host.environment["GITHUB_SHA"], platform.machine()), subprocess.run
    )


def _cli_context(target: TrialTarget) -> TrialContext:
    """Compose paths and platform adapters after the CLI selects a target."""
    from installer_trial import (
        PlatformTrialContext,
        TrialAdapters,
        TrialContext,
        TrialPaths,
        platform_trials,
    )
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
        platform_trials(PlatformTrialContext(target, host, runtime, root)),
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

    from installer_trial import TrialTarget

    target = TrialTarget(*arguments)
    if context is None:
        context = _cli_context(target)
    require(context.target == target, "Qualification target differs from CLI arguments")
    receipt, evidence = run_qualification(context)
    write_receipt(receipt, evidence)


if __name__ == "__main__":
    main()
