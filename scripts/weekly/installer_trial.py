"""Generate native package evidence on a fresh GitHub-hosted machine."""

import json
import os
import platform
import subprocess
import sys
from collections.abc import Callable, Mapping
from pathlib import Path
from typing import NamedTuple, TypeVar

import native
import policy
from artifacts import digest
from native import NativeContext, NativePaths, ProcessRunner, Runner
from policy import (
    delivery,
    hosted_runner_policy,
    names,
    package_suffix,
    previous_tag,
    require,
)
from runner_facts import runner_facts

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
    """Select the installer or portable ZIP qualified for one native target."""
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


def qualify(context: TrialContext) -> dict[str, object]:
    """Run one platform trial and return its receipt without writing files."""
    target, host, runtime, paths, adapters = context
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
    result = (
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


def _platform_trials(context: PlatformTrialContext) -> Mapping[str, PlatformTrial]:
    """Build platform adapters once at the CLI composition boundary."""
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


def _cli_host() -> TrialHost:
    """Read the host environment and operating system at the CLI edge."""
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
    """Bind commit, machine and process adapters for native qualification."""
    return TrialRuntime(
        Runner(host.environment["GITHUB_SHA"], platform.machine()), subprocess.run
    )


def print_versions(current: str) -> None:
    """Print the previous and current package versions for the weekly lane."""
    prior = previous_tag(current)
    print(f"PREVIOUS_WEEK={prior}")
    print(f"PREVIOUS_VERSION={policy.desktop_version(prior)}")
    print(f"CURRENT_VERSION={policy.desktop_version(current)}")


def run_qualification(
    context: TrialContext,
) -> tuple[Path, dict[str, object]]:
    """Return receipt evidence from a composed trial without persisting it."""
    evidence = qualify(context)
    receipt = context.paths.qualification / (
        f"{context.target.system}-{context.target.arch}.json"
    )
    return receipt, evidence


def write_receipt(path: Path, evidence: dict[str, object]) -> None:
    """Persist one complete qualification receipt after the trial succeeds."""
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(evidence), encoding="utf-8")


def _cli_context(target: TrialTarget) -> TrialContext:
    """Compose runner ports and paths once, after the CLI selects a target."""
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
        _platform_trials(PlatformTrialContext(target, host, runtime, root)),
        native.smoke,
    )
    return TrialContext(target, host, runtime, paths, adapters)


def main(
    arguments: list[str] | None = None,
    context: TrialContext | None = None,
) -> None:
    """Dispatch version reporting or compose one installer qualification."""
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
