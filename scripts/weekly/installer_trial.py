"""Generate native package evidence on a fresh GitHub-hosted machine."""

import json
import os
import platform
import subprocess
import sys
from collections.abc import Callable, Mapping
from datetime import timedelta
from pathlib import Path
from typing import NamedTuple

import native
from artifacts import digest
from native import NativeContext, NativePaths, ProcessRunner, Runner
from policy import names, require, week

SUFFIX = {"linux": ".rpm", "macos": ".pkg", "windows": ".msi"}
PlatformTrial = Callable[[Path, Path, str], dict[str, object]]
PortableSmoke = Callable[[Path, NativeContext], None]


class TrialPaths(NamedTuple):
    previous: Path
    weekly: Path
    qualification: Path
    native: NativePaths


class TrialPorts(NamedTuple):
    environment: Mapping[str, str]
    host_system: str
    identity: Runner
    process: ProcessRunner
    paths: TrialPaths
    platform_trials: Mapping[str, PlatformTrial]
    portable_smoke: PortableSmoke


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
    system: str
    environment: Mapping[str, str]
    host_system: str
    uid: int | None
    process: ProcessRunner
    root: Path


class CliOptions(NamedTuple):
    environment: Mapping[str, str]
    host_system: str
    machine: str
    uid: int | None
    process: ProcessRunner
    root: Path
    platform_trials: Mapping[str, PlatformTrial] | None = None
    portable_smoke: PortableSmoke | None = None


def previous_tag(tag: str) -> str:
    """Use the preceding Monday even across a year boundary."""
    return f"weekly-{week(tag) - timedelta(days=7)}"


def desktop_version(tag: str) -> str:
    """Encode the Monday in three package version fields, e.g. 26.12.28."""
    day = week(tag)
    require(2000 <= day.year < 2100, "Outside the weekly installer version range")
    return f"{day.year - 2000}.{day.month}.{day.day}"


def qualified_package(tag: str, system: str, arch: str, folder: Path) -> Path:
    """Select the installer or portable ZIP qualified for one native target."""
    suffix = ".zip" if system == "windows" and arch == "aarch64" else SUFFIX[system]
    (filename,) = (name for name in names(tag, system, arch) if name.endswith(suffix))
    return folder / filename


def hosted_runner(system: str, environment: Mapping[str, str]) -> None:
    """Refuse qualification commands outside the disposable hosted job."""
    expected = {"windows": "Windows", "linux": "Linux", "macos": "macOS"}
    require(system in expected, f"Unsupported installer platform: {system}")
    require(environment.get("GITHUB_ACTIONS") == "true", "Requires GitHub Actions")
    require(
        environment.get("WEEKLY_RUNNER_ENVIRONMENT") == "github-hosted",
        "Requires a hosted VM",
    )
    require(environment.get("RUNNER_OS") == expected[system], "Wrong operating system")
    require(
        environment.get("WEEKLY_INSTALL_TRIAL") == "true", "Installer trial not enabled"
    )


def _portable_trial(
    previous: Path,
    current: Path,
    arch: str,
    ports: TrialPorts,
) -> dict[str, object]:
    """Extract and PTY-smoke both Windows ARM64 ZIPs without an install claim."""
    context = native.NativeContext(
        "windows", arch, ports.identity, ports.paths.native, ports.process
    )
    previous_digest = digest(previous)
    current_digest = digest(current)
    ports.portable_smoke(previous, context)
    ports.portable_smoke(current, context)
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
    """Select the native install lifecycle registered by the CLI adapter."""
    require(system in platform_trials, f"No installer trial registered for {system}")
    return platform_trials[system]


def assemble_receipt(receipt: ReceiptInput) -> dict[str, object]:
    """Build qualification evidence from the completed trial and verified package."""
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


def qualify(tag: str, system: str, arch: str, ports: TrialPorts) -> dict[str, object]:
    """Run one platform trial and return its receipt without writing files."""
    hosted_runner(system, ports.environment)
    expected_host = {"windows": "Windows", "linux": "Linux", "macos": "Darwin"}[system]
    require(ports.host_system == expected_host, "Wrong host operating system")
    previous_tag_value = previous_tag(tag)
    old = qualified_package(previous_tag_value, system, arch, ports.paths.previous)
    current = qualified_package(tag, system, arch, ports.paths.weekly)
    old_path, current_path = old.resolve(strict=True), current.resolve(strict=True)
    checksum = digest(current_path)
    delivery = "portable" if system == "windows" and arch == "aarch64" else "installer"
    result = (
        _portable_trial(old_path, current_path, arch, ports)
        if delivery == "portable"
        else select_platform_trial(system, ports.platform_trials)(
            old_path, current_path, arch
        )
    )
    require(checksum == digest(current_path), "Package changed during qualification")
    return assemble_receipt(
        ReceiptInput(
            result,
            tag,
            previous_tag_value,
            ports.identity.commit,
            system,
            arch,
            current_path,
            checksum,
            delivery,
        )
    )


def _platform_trials(context: PlatformTrialContext) -> Mapping[str, PlatformTrial]:
    """Build platform adapters once at the CLI composition boundary."""
    adapters = {
        "linux": _unix_trial,
        "macos": _unix_trial,
        "windows": _windows_trial,
    }
    adapter = adapters.get(context.system)
    if adapter is None:
        raise ValueError(f"Unsupported installer platform: {context.system}")
    return {context.system: adapter(context)}


def _bind_trial(
    qualify: Callable[..., dict[str, object]], ports: object
) -> PlatformTrial:
    return lambda previous, current, arch: qualify(previous, current, arch, ports)


def _unix_trial(context: PlatformTrialContext) -> PlatformTrial:
    if context.uid is None:
        raise ValueError(f"Missing {context.system} runner user identity")
    if context.system == "linux":
        from linux_installer import HostContext, LinuxPaths, LinuxTrialPorts, qualify

        ports = LinuxTrialPorts(
            context.process,
            LinuxPaths(context.root / "dist", Path("/opt/Hyper")),
            os.lstat,
            HostContext(context.host_system, context.uid, context.environment),
        )
    elif context.system == "macos":
        from macos_installer import HostContext, MacPaths, MacPorts, qualify

        ports = MacPorts(
            context.process,
            MacPaths(Path("/Applications/Hyper.app"), "co.zeit.hyper"),
            context.uid,
            HostContext(context.host_system, context.environment),
        )
    else:
        raise ValueError(f"Unsupported Unix installer platform: {context.system}")
    return _bind_trial(qualify, ports)


def _windows_trial(context: PlatformTrialContext) -> PlatformTrial:
    from windows_installer import HostContext, qualify

    host = HostContext(context.host_system, context.environment, context.process)
    return _bind_trial(qualify, host)


def _cli_options() -> CliOptions:
    """Read machine, process and environment dependencies at the CLI edge."""
    host_system = platform.system()
    uid = (
        os.geteuid()
        if host_system == "Linux"
        else os.getuid()
        if host_system == "Darwin"
        else None
    )
    return CliOptions(
        os.environ,
        host_system,
        platform.machine(),
        uid,
        subprocess.run,
        Path.cwd(),
    )


def main(
    arguments: list[str] | None = None,
    *,
    options: CliOptions | None = None,
) -> None:
    """Read CLI dependencies, run qualification, and persist the receipt."""
    arguments = sys.argv[1:] if arguments is None else arguments
    if arguments[0] == "versions":
        current = arguments[1]
        prior = previous_tag(current)
        print(f"PREVIOUS_WEEK={prior}")
        print(f"PREVIOUS_VERSION={desktop_version(prior)}")
        print(f"CURRENT_VERSION={desktop_version(current)}")
        return
    tag, system, arch = arguments
    options = _cli_options() if options is None else options
    identity = native.Runner(options.environment["GITHUB_SHA"], options.machine)
    paths = TrialPaths(
        options.root / "target/previous",
        options.root / "target/weekly",
        options.root / "target/qualification",
        NativePaths(
            options.root / "cache",
            options.root / "dist",
            options.root / "target/weekly",
            options.root / "node_modules/electron/dist",
        ),
    )
    trials = (
        _platform_trials(
            PlatformTrialContext(
                system,
                options.environment,
                options.host_system,
                options.uid,
                options.process,
                options.root,
            )
        )
        if options.platform_trials is None
        else options.platform_trials
    )
    ports = TrialPorts(
        options.environment,
        options.host_system,
        identity,
        options.process,
        paths,
        trials,
        native.smoke if options.portable_smoke is None else options.portable_smoke,
    )
    evidence = qualify(tag, system, arch, ports)
    receipt = paths.qualification / f"{system}-{arch}.json"
    receipt.parent.mkdir(parents=True, exist_ok=True)
    receipt.write_text(json.dumps(evidence), encoding="utf-8")


if __name__ == "__main__":
    main()
