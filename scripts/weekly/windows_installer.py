"""Run a checked MSI upgrade and remove both products on a disposable VM."""

import subprocess
from collections.abc import Sequence
from pathlib import Path

from weekly_targets import require
from windows_inspection import (
    HostContext,
    MsiMetadata,
    PackagePair,
    Runner,
    inspect_packages,
    installed_product,
    verify_installed,
)
from windows_inspection import version as parse_version

# Neither native process returns data over stdio. Keep a grandchild from
# holding the Actions log pipe open after the trial has already finished.
TRIAL_STREAMS = dict.fromkeys(("stdin", "stdout", "stderr"), subprocess.DEVNULL)
INSTALL_TIMEOUT = 110
SMOKE_TIMEOUT = 210


def _msiexec(runner: Runner, mode: str, value: Path | str, log: Path) -> None:
    runner(
        ["msiexec.exe", mode, str(value), "/qn", "/norestart", "/Le!", str(log)],
        check=True,
        timeout=INSTALL_TIMEOUT,
        **TRIAL_STREAMS,
    )


def _remove_installed_products(
    products: Sequence[MsiMetadata], runner: Runner, log_dir: Path
) -> None:
    for product in products:
        state = installed_product(product, runner)
        if state.installed:
            _msiexec(
                runner,
                "/x",
                product.product_code,
                log_dir / f"uninstall-{product.product_code.strip('{}')}.log",
            )


def _run_upgrade(
    packages: PackagePair, host: HostContext, log_dir: Path
) -> tuple[str, str, Path]:
    runner = host.runner
    try:
        previous = packages.previous
        current = packages.current
        host.report("MSI trial: install previous", None)
        _msiexec(runner, "/i", packages.previous_path, log_dir / "install-previous.log")
        host.report("MSI trial: verify previous", None)
        upgraded_from, _ = verify_installed(previous, packages.arch, runner)
        host.report("MSI trial: upgrade", None)
        _msiexec(runner, "/i", packages.current_path, log_dir / "upgrade-current.log")
        host.report("MSI trial: verify upgrade", None)
        version, executable = verify_installed(current, packages.arch, runner)
        require(
            not installed_product(previous, runner).installed,
            "MSI upgrade left the previous ProductCode installed",
        )
        require(
            parse_version(version) > parse_version(upgraded_from),
            "Installed current MSI is not newer than the previous version",
        )
        host.report("MSI trial: check terminal", None)
        with (log_dir / "pty-smoke.log").open("xb") as diagnostics:
            runner(
                ["bun", "test/e2e/weekly-smoke.ts", str(executable)],
                check=True,
                timeout=SMOKE_TIMEOUT,
                **{**TRIAL_STREAMS, "stderr": diagnostics},
            )
        return upgraded_from, version, executable
    finally:
        host.report("MSI trial: clean up", None)
        _remove_installed_products(
            (packages.current, packages.previous), runner, log_dir
        )


def _verify_removed(packages: PackagePair, runner: Runner, executable: Path) -> None:
    for product in (packages.current, packages.previous):
        if installed_product(product, runner).installed:
            raise ValueError(f"MSI product was not removed: {product.product_code}")
    if executable.exists():
        raise ValueError("Installed executable remains after uninstall")


def qualify(
    previous: Path,
    current: Path,
    arch: str,
    host: HostContext,
) -> dict[str, object]:
    """Run an MSI upgrade after inspecting both packages.

    Parameters
    ----------
    previous, current : Path
        Weekly MSI packages in installation order.
    arch : str
        Required architecture for the packages and installed executable.
    host : HostContext
        Disposable runner, diagnostic directory factory and reporter.

    Returns
    -------
    dict
        Installation, upgrade, terminal, removal and signature evidence.

    Notes
    -----
    Inspection requires a disposable GitHub-hosted Windows runner. The trial
    installs the earlier MSI and upgrades it in place. Cleanup attempts to
    remove registered products even after a failed upgrade or terminal check.

    Raises
    ------
    RuntimeError
        A related MSI is already installed on the disposable runner.
    ValueError
        Runner, package, installation or removal evidence is invalid.
    subprocess.SubprocessError
        A native command fails or exceeds its time limit.
    OSError
        A package, diagnostic file or native executable is unavailable.
    """
    host.report("MSI trial: inspect packages", None)
    packages, signature = inspect_packages(previous, current, arch, host)
    log_dir = host.create_logs(host.environment)
    upgraded_from, upgraded_to, executable = _run_upgrade(packages, host, log_dir)
    host.report("MSI trial: verify removal", None)
    _verify_removed(packages, host.runner, executable)
    return {
        "upgraded_from": upgraded_from,
        "upgraded_to": upgraded_to,
        "installed": True,
        "removed": True,
        "upgrade_succeeded": True,
        "pty_smoke": True,
        "signature": signature,
    }
