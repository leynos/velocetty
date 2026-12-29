"""Qualify a Windows MSI upgrade on a disposable GitHub-hosted runner."""

from __future__ import annotations

import json
import re
import subprocess
import sys
import tempfile
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import NamedTuple

from native import architecture
from runner_facts import hosted_runner_policy, runner_facts

EXECUTABLE_NAME = "Hyper.exe"
# Neither native process returns data over stdio. Keep a grandchild from
# holding the Actions log pipe open after the trial has already finished.
TRIAL_STREAMS = dict.fromkeys(("stdin", "stdout", "stderr"), subprocess.DEVNULL)
INSTALL_TIMEOUT = 600
POWERSHELL_TIMEOUT = 60
Runner = Callable[..., subprocess.CompletedProcess[str]]


class HostContext(NamedTuple):
    system: str
    environment: Mapping[str, str]
    runner: Runner


@dataclass(frozen=True)
class MsiMetadata:
    product_name: str
    product_version: str
    product_code: str
    upgrade_code: str
    template: str
    main_component_code: str


class InstalledProduct(NamedTuple):
    installed: bool
    version: str
    executable: Path | None


class PackagePair(NamedTuple):
    previous_path: Path
    previous: MsiMetadata
    current_path: Path
    current: MsiMetadata
    arch: str


def _powershell(script: str) -> list[str]:
    return ["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", script]


def _ps_literal(value: str) -> str:
    return "'" + value.replace("'", "''") + "'"


def _run_output(runner: Runner, command: Sequence[str], timeout: int) -> str:
    result = runner(
        list(command), check=True, timeout=timeout, capture_output=True, text=True
    )
    output = result.stdout.strip()
    if not output:
        raise ValueError(f"Command returned no output: {command[0]}")
    return output


def _text_field(value: object, field: str) -> str:
    if not isinstance(value, str) or not value.strip():
        raise ValueError(f"MSI metadata is missing {field}")
    return value.strip()


def _metadata(package: Path, runner: Runner) -> MsiMetadata:
    path = _ps_literal(str(package))
    script = f"""
$ErrorActionPreference = 'Stop'
# Read properties from the MSI database, not its artifact filename.
$installer = New-Object -ComObject WindowsInstaller.Installer; $database = $installer.OpenDatabase({path}, 0)
function ReadProperty($name) {{
  $view = $database.OpenView("SELECT ``Value`` FROM ``Property`` WHERE ``Property``='$name'"); [void]$view.Execute(); $record = $view.Fetch()
  if ($null -eq $record) {{ throw "Missing MSI property: $name" }}
  return $record.StringData(1)
}}
$summary = $database.SummaryInformation(0)
$fileView = $database.OpenView("SELECT ``Component_``, ``FileName`` FROM ``File``"); [void]$fileView.Execute()
$mainComponent = ''
while ($fileRecord = $fileView.Fetch()) {{
  $fileName = $fileRecord.StringData(2).Split('|')[-1]
  if ($fileName -ieq '{EXECUTABLE_NAME}') {{
    $mainComponent = $fileRecord.StringData(1)
    break
  }}
}}
if ([string]::IsNullOrWhiteSpace($mainComponent)) {{ throw 'Missing Hyper.exe component' }}
$componentView = $database.OpenView("SELECT ``ComponentId`` FROM ``Component`` WHERE ``Component``='$mainComponent'"); [void]$componentView.Execute(); $componentRecord = $componentView.Fetch()
if ($null -eq $componentRecord) {{ throw 'Missing main executable component code' }}
[pscustomobject]@{{
  ProductName = (ReadProperty 'ProductName')
  ProductVersion = (ReadProperty 'ProductVersion')
  ProductCode = (ReadProperty 'ProductCode')
  UpgradeCode = (ReadProperty 'UpgradeCode')
  Template = $summary.Property(7)
  MainComponentCode = $componentRecord.StringData(1)
}} | ConvertTo-Json -Compress
""".strip()
    output = _run_output(runner, _powershell(script), POWERSHELL_TIMEOUT)
    record = json.loads(output)
    if not isinstance(record, dict):
        raise TypeError(f"Invalid MSI metadata: {package}")
    return MsiMetadata(
        product_name=_text_field(record.get("ProductName"), "ProductName"),
        product_version=_text_field(record.get("ProductVersion"), "ProductVersion"),
        product_code=_text_field(record.get("ProductCode"), "ProductCode"),
        upgrade_code=_text_field(record.get("UpgradeCode"), "UpgradeCode"),
        template=_text_field(record.get("Template"), "SummaryInformation Template"),
        main_component_code=_text_field(
            record.get("MainComponentCode"), "main executable ComponentCode"
        ),
    )


def _version(value: str) -> tuple[int, int, int, int]:
    if not re.fullmatch(r"\d+\.\d+\.\d+(?:\.\d+)?", value):
        raise ValueError(f"Unsupported MSI ProductVersion: {value}")
    parts = [int(part) for part in value.split(".")]
    return parts[0], parts[1], parts[2], parts[3] if len(parts) == 4 else 0


def _metadata_architecture(template: str) -> str:
    label = template.strip().split(";", 1)[0].lower()
    try:
        return {"x64": "x86_64", "arm64": "aarch64"}[label]
    except KeyError as exc:
        raise ValueError(f"Unsupported installer architecture: {template}") from exc


def _require(condition: bool, message: str) -> None:
    if not condition:
        raise ValueError(message)


def _verify_package_pair(
    previous: MsiMetadata, current: MsiMetadata, arch: str
) -> None:
    _require(arch in {"x86_64", "aarch64"}, f"Unsupported Windows architecture: {arch}")
    for package in (previous, current):
        actual_arch = _metadata_architecture(package.template)
        _require(
            actual_arch == arch,
            f"Wrong MSI architecture for {package.product_version}: "
            f"expected {arch}, found {actual_arch} ({package.template})",
        )
    _require(
        previous.product_name.casefold() == current.product_name.casefold(),
        "Previous and current MSI product names differ",
    )
    _require(
        previous.upgrade_code.casefold() == current.upgrade_code.casefold(),
        "Previous and current MSI UpgradeCode values differ",
    )
    _require(
        previous.product_code.casefold() != current.product_code.casefold(),
        "Previous and current MSI ProductCode values are identical",
    )
    _require(
        _version(current.product_version) > _version(previous.product_version),
        "Current MSI ProductVersion must be newer than previous",
    )


def _signature(package: Path, runner: Runner) -> str:
    script = (
        "$ErrorActionPreference = 'Stop'; "
        f"(Get-AuthenticodeSignature -LiteralPath {_ps_literal(str(package))}).Status.ToString()"
    )
    status = _run_output(runner, _powershell(script), POWERSHELL_TIMEOUT)
    if status not in {"Valid", "NotSigned"}:
        raise ValueError(f"Invalid Authenticode state for {package.name}: {status}")
    return "signed" if status == "Valid" else "unsigned"


def _signature_report(previous: str, current: str) -> dict[str, str]:
    is_signed = previous == current == "signed"
    return {
        "state": "signed" if is_signed else "unsigned",
        "disclosure": (
            "Both MSI files have valid Authenticode signatures."
            if is_signed
            else "At least one MSI is unsigned; this qualification does not verify "
            f"publisher identity (previous={previous}, current={current})."
        ),
    }


def _related_products(upgrade_code: str, runner: Runner) -> list[str]:
    script = f"""
$ErrorActionPreference = 'Stop'
# Include every registered product with this MSI UpgradeCode, not just the pair.
$installer = New-Object -ComObject WindowsInstaller.Installer; $code = {_ps_literal(upgrade_code)}
$products = @($installer.RelatedProducts($code) | Where-Object {{ $_ }})
[pscustomobject]@{{ productCodes = $products }} | ConvertTo-Json -Compress
""".strip()
    record = json.loads(_run_output(runner, _powershell(script), POWERSHELL_TIMEOUT))
    if not isinstance(record, dict):
        raise TypeError("Invalid related-product response")
    products = record.get("productCodes")
    if not isinstance(products, list) or any(
        not isinstance(code, str) for code in products
    ):
        raise TypeError("Invalid related-product codes")
    return products


def _installed_product(metadata: MsiMetadata, runner: Runner) -> InstalledProduct:
    script = f"""
$ErrorActionPreference = 'Stop'
# Query Windows Installer for the registered product and installed version.
$installer = New-Object -ComObject WindowsInstaller.Installer; $code = {_ps_literal(metadata.product_code)}
$component = {_ps_literal(metadata.main_component_code)}; $state = $installer.ProductState($code)
$installed = $state -in @(3, 4, 5)
$version = ''
$executable = ''
if ($installed) {{
  $version = $installer.ProductInfo($code, 'VersionString')
  $executable = $installer.ComponentPath($code, $component)
}}
[pscustomobject]@{{ installed = $installed; version = $version; executable = $executable }} |
  ConvertTo-Json -Compress
""".strip()
    record = json.loads(_run_output(runner, _powershell(script), POWERSHELL_TIMEOUT))
    if not isinstance(record, dict) or not isinstance(record.get("installed"), bool):
        raise TypeError(
            f"Invalid installed-product response for {metadata.product_code}"
        )
    version = record.get("version", "")
    executable = record.get("executable", "")
    if not isinstance(version, str) or not isinstance(executable, str):
        raise TypeError(f"Invalid installed-product fields for {metadata.product_code}")
    return InstalledProduct(
        installed=record["installed"],
        version=version.strip(),
        executable=Path(executable) if executable.strip() else None,
    )


def _verify_installed(
    metadata: MsiMetadata, arch: str, runner: Runner
) -> tuple[str, Path]:
    product = _installed_product(metadata, runner)
    if not product.installed or product.executable is None:
        raise ValueError(f"MSI product {metadata.product_code} is not installed")
    _require(
        _version(product.version) == _version(metadata.product_version),
        f"Installed version mismatch: expected {metadata.product_version}, found {product.version}",
    )
    executable = product.executable
    _require(
        executable.is_file(),
        f"Installed application executable is missing: {executable}",
    )
    _require(
        architecture(executable, "windows") == arch,
        f"Wrong installed executable architecture: {executable}",
    )
    return product.version, executable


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
        state = _installed_product(product, runner)
        if state.installed:
            _msiexec(
                runner,
                "/x",
                product.product_code,
                log_dir / f"uninstall-{product.product_code.strip('{}')}.log",
            )


def _run_upgrade(
    packages: PackagePair, runner: Runner, log_dir: Path
) -> tuple[str, str, Path]:
    try:
        previous = packages.previous
        current = packages.current
        print("MSI trial: install previous", file=sys.stderr, flush=True)
        _msiexec(runner, "/i", packages.previous_path, log_dir / "install-previous.log")
        print("MSI trial: verify previous", file=sys.stderr, flush=True)
        upgraded_from, _ = _verify_installed(previous, packages.arch, runner)
        print("MSI trial: upgrade", file=sys.stderr, flush=True)
        _msiexec(runner, "/i", packages.current_path, log_dir / "upgrade-current.log")
        print("MSI trial: verify upgrade", file=sys.stderr, flush=True)
        version, executable = _verify_installed(current, packages.arch, runner)
        _require(
            not _installed_product(previous, runner).installed,
            "MSI upgrade left the previous ProductCode installed",
        )
        _require(
            _version(version) > _version(upgraded_from),
            "Installed current MSI is not newer than the previous version",
        )
        print("MSI trial: check terminal", file=sys.stderr, flush=True)
        with (log_dir / "pty-smoke.log").open("xb") as diagnostics:
            runner(
                ["bun", "test/e2e/weekly-smoke.ts", str(executable)],
                check=True,
                timeout=INSTALL_TIMEOUT,
                **{**TRIAL_STREAMS, "stderr": diagnostics},
            )
        return upgraded_from, version, executable
    finally:
        print("MSI trial: clean up", file=sys.stderr, flush=True)
        _remove_installed_products(
            (packages.current, packages.previous), runner, log_dir
        )


def _verify_removed(packages: PackagePair, runner: Runner, executable: Path) -> None:
    for product in (packages.current, packages.previous):
        if _installed_product(product, runner).installed:
            raise ValueError(f"MSI product was not removed: {product.product_code}")
    if executable.exists():
        raise ValueError("Installed executable remains after uninstall")


def qualify(
    previous: Path,
    current: Path,
    arch: str,
    host: HostContext,
) -> dict[str, object]:
    """Qualify with an injected host, e.g. `qualify(old, new, arch, host)`."""
    hosted_runner_policy("windows", runner_facts(host.environment, host.system, None))
    runner = host.runner
    previous, current = (path.resolve(strict=True) for path in (previous, current))
    _require(
        all(package.suffix.lower() == ".msi" for package in (previous, current)),
        "Both weekly packages must be MSI files",
    )
    _require(
        previous != current
        and all(package.is_file() for package in (previous, current)),
        "Previous and current MSI files must be distinct regular files",
    )
    print("MSI trial: inspect packages", file=sys.stderr, flush=True)
    previous_metadata = _metadata(previous, runner)
    current_metadata = _metadata(current, runner)
    _verify_package_pair(previous_metadata, current_metadata, arch)
    signature = _signature_report(
        _signature(previous, runner), _signature(current, runner)
    )
    packages = PackagePair(
        previous,
        previous_metadata,
        current,
        current_metadata,
        arch,
    )
    if _related_products(packages.previous.upgrade_code, runner):
        raise RuntimeError(
            "Disposable runner already has a related Hyper MSI installed"
        )
    logs = Path(host.environment["GITHUB_WORKSPACE"]) / "target/msi-logs"
    logs.mkdir(parents=True, exist_ok=True)
    log_dir = Path(tempfile.mkdtemp(prefix="trial-", dir=logs))
    upgraded_from, upgraded_to, executable = _run_upgrade(packages, runner, log_dir)
    print("MSI trial: verify removal", file=sys.stderr, flush=True)
    _verify_removed(packages, runner, executable)
    return {
        "upgraded_from": upgraded_from,
        "upgraded_to": upgraded_to,
        "installed": True,
        "removed": True,
        "upgrade_succeeded": True,
        "pty_smoke": True,
        "signature": signature,
    }
