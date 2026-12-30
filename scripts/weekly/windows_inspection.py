"""Inspect a Windows MSI upgrade on a disposable GitHub-hosted runner."""

from __future__ import annotations

import json
import re
import subprocess
from collections.abc import Callable, Mapping, Sequence
from contextlib import AbstractContextManager
from dataclasses import dataclass
from pathlib import Path
from typing import BinaryIO, NamedTuple

from native import architecture
from reporting import report
from runner_facts import hosted_runner_policy, runner_facts
from trial_io import LogDirectory, Reporter, create_msi_logs
from weekly_targets import require

EXECUTABLE_NAME = "Hyper.exe"
POWERSHELL_TIMEOUT = 15
Runner = Callable[..., subprocess.CompletedProcess[str]]
DiagnosticLog = Callable[[Path], AbstractContextManager[BinaryIO]]


def open_diagnostic_log(path: Path) -> BinaryIO:
    """Create one exclusive binary log for child diagnostics."""
    return path.open("xb")


def run_trial_process(
    runner: Runner,
    command: Sequence[str | Path],
    *,
    timeout: int,
    stderr: BinaryIO | int | None = None,
) -> subprocess.CompletedProcess[str]:
    """Keep trial children away from runner pipes while capturing optional diagnostics."""
    return runner(
        command,
        check=True,
        timeout=timeout,
        stdin=subprocess.DEVNULL,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL if stderr is None else stderr,
    )


class HostContext(NamedTuple):
    system: str
    environment: Mapping[str, str]
    runner: Runner
    create_logs: LogDirectory = create_msi_logs
    report: Reporter = report
    open_diagnostic_log: DiagnosticLog = open_diagnostic_log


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


def version(value: str) -> tuple[int, int, int, int]:
    """Parse an MSI product version for numerical comparisons.

    Parameters
    ----------
    value : str
        Dotted MSI product version.

    Returns
    -------
    tuple[int, int, int, int]
        Four numeric fields with a missing revision set to zero.

    Raises
    ------
    ValueError
        A component is missing or non-numeric.
    """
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


def _verify_package_pair(
    previous: MsiMetadata, current: MsiMetadata, arch: str
) -> None:
    require(arch in {"x86_64", "aarch64"}, f"Unsupported Windows architecture: {arch}")
    for package in (previous, current):
        actual_arch = _metadata_architecture(package.template)
        require(
            actual_arch == arch,
            f"Wrong MSI architecture for {package.product_version}: "
            f"expected {arch}, found {actual_arch} ({package.template})",
        )
    require(
        previous.product_name.casefold() == current.product_name.casefold(),
        "Previous and current MSI product names differ",
    )
    require(
        previous.upgrade_code.casefold() == current.upgrade_code.casefold(),
        "Previous and current MSI UpgradeCode values differ",
    )
    require(
        previous.product_code.casefold() != current.product_code.casefold(),
        "Previous and current MSI ProductCode values are identical",
    )
    require(
        version(current.product_version) > version(previous.product_version),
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


def installed_product(metadata: MsiMetadata, runner: Runner) -> InstalledProduct:
    """Query product state without invoking the installer.

    Parameters
    ----------
    metadata : MsiMetadata
        Checked MSI product and component identifiers.
    runner : Runner
        Windows Installer query adapter.

    Returns
    -------
    InstalledProduct
        Registration status, product version and executable location.

    Raises
    ------
    TypeError
        The installer returned malformed registration data.
    """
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


def verify_installed(
    metadata: MsiMetadata, arch: str, runner: Runner
) -> tuple[str, Path]:
    """Match a registered component to its package and CPU.

    Parameters
    ----------
    metadata : MsiMetadata
        Checked MSI product and component identifiers.
    arch : str
        Required CPU architecture in the weekly matrix.
    runner : Runner
        Windows Installer query adapter.

    Returns
    -------
    tuple[str, Path]
        Installed version and verified executable path.

    Raises
    ------
    ValueError
        The registered product differs from the expected installation.
    """
    product = installed_product(metadata, runner)
    if not product.installed or product.executable is None:
        raise ValueError(f"MSI product {metadata.product_code} is not installed")
    require(
        version(product.version) == version(metadata.product_version),
        f"Installed version mismatch: expected {metadata.product_version}, found {product.version}",
    )
    executable = product.executable
    require(
        executable.is_file(),
        f"Installed application executable is missing: {executable}",
    )
    require(
        architecture(executable, "windows") == arch,
        f"Wrong installed executable architecture: {executable}",
    )
    return product.version, executable


def inspect_packages(
    previous: Path,
    current: Path,
    arch: str,
    host: HostContext,
) -> tuple[PackagePair, dict[str, str]]:
    """Inspect a package pair before any change to the host.

    Parameters
    ----------
    previous, current : Path
        Distinct MSI packages in upgrade order.
    arch : str
        Required processor architecture.
    host : HostContext
        Hosted runner identity and query adapter.

    Returns
    -------
    tuple
        Checked product identities and signature disclosure.
    """
    hosted_runner_policy("windows", runner_facts(host.environment, host.system, None))
    runner = host.runner
    previous, current = (path.resolve(strict=True) for path in (previous, current))
    require(
        all(package.suffix.lower() == ".msi" for package in (previous, current)),
        "Both weekly packages must be MSI files",
    )
    require(
        previous != current
        and all(package.is_file() for package in (previous, current)),
        "Previous and current MSI files must be distinct regular files",
    )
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
    return packages, signature
