"""Exercise macOS and Windows package staging without installing packages."""

import json
import subprocess
import unittest
import zipfile
from contextlib import chdir
from dataclasses import dataclass, field
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

import native
from artifacts import digest
from macos_installer import pkg_architectures
from policy import names
from test_policy import SHA, TAG


def native_context(
    system: str, arch: str, process: native.ProcessRunner
) -> native.NativeContext:
    paths = native.NativePaths(
        Path("cache"),
        Path("dist"),
        Path("target/weekly"),
        Path("node_modules/electron/dist"),
    )
    return native.NativeContext(system, arch, native.Runner(SHA, arch), paths, process)


def binary_header(system: str, arch: str) -> bytes:
    """Return the smallest recognizable native header for the requested target."""
    if system == "macos":
        machine = {"x86_64": 0x1000007, "aarch64": 0x100000C}[arch]
        return b"\xcf\xfa\xed\xfe" + machine.to_bytes(4, "little")
    machine = {"x86_64": 0x8664, "aarch64": 0xAA64}[arch]
    return (
        b"MZ"
        + bytes(58)
        + (64).to_bytes(4, "little")
        + b"PE\0\0"
        + machine.to_bytes(2, "little")
    )


def snapshot_names(system: str, arch: str) -> tuple[str, str]:
    """Return the two snapshot names installed beside this platform's runtime."""
    if system == "macos":
        suffix = "arm64" if arch == "aarch64" else arch
        return "snapshot_blob.bin", f"v8_context_snapshot.{suffix}.bin"
    return "snapshot_blob.bin", "v8_context_snapshot.bin"


def snapshot_source(system: str, arch: str) -> Path:
    """Return the source directory selected by the weekly workflow."""
    target = {"x86_64": "x64", "aarch64": "arm64"}[arch]
    if system == "windows" and arch == "aarch64":
        return Path("node_modules/electron/dist")
    return Path("cache", target)


def write_snapshot_sources(system: str, arch: str) -> None:
    source = snapshot_source(system, arch)
    source.mkdir(parents=True, exist_ok=True)
    for name in snapshot_names(system, arch):
        (source / name).write_bytes(f"{system}-{arch}-{name}".encode())


@dataclass(frozen=True)
class PayloadFaults:
    missing: frozenset[str] = frozenset()
    malformed: frozenset[str] = frozenset()
    wrong_arch: frozenset[str] = frozenset()
    missing_snapshots: frozenset[str] = frozenset()
    stale_snapshots: frozenset[str] = frozenset()


@dataclass(frozen=True)
class PayloadSpec:
    system: str
    arch: str
    faults: PayloadFaults


def write_payload(
    root: Path,
    system: str,
    arch: str,
    faults: PayloadFaults | None = None,
) -> Path:
    """Create a small app tree while keeping package checks real."""
    spec = PayloadSpec(system, arch, faults or PayloadFaults())
    binary, snapshots = application_paths(root, spec.system)
    write_native_components(root, binary, spec)
    write_snapshot_payload(snapshots, spec)
    return binary


def application_paths(root: Path, system: str) -> tuple[Path, Path]:
    if system == "macos":
        contents = root / "Applications/Velocetty.app/Contents"
        binary = contents / "MacOS/Hyper"
        snapshots = (
            contents / "Frameworks/Electron Framework.framework/Versions/A/Resources"
        )
    else:
        binary = root / "Hyper.exe"
        snapshots = root
    return binary, snapshots


def write_native_components(
    root: Path,
    binary: Path,
    spec: PayloadSpec,
) -> None:
    pty = root / "resources/app/node_modules/node-pty/build/Release/pty.node"
    helper = root / "resources/bin" / ("bun" if spec.system == "macos" else "bun.exe")
    components = {"binary": binary, "pty": pty, "bun": helper}
    for name, path in components.items():
        if name in spec.faults.missing:
            continue
        path.parent.mkdir(parents=True, exist_ok=True)
        component_arch = (
            {"x86_64": "aarch64", "aarch64": "x86_64"}[spec.arch]
            if name in spec.faults.wrong_arch
            else spec.arch
        )
        if name in spec.faults.malformed:
            content = b"MZ" + bytes(58) + (64).to_bytes(4, "little") + b"NOPE\0\0"
        else:
            content = binary_header(spec.system, component_arch)
        path.write_bytes(content)


def write_snapshot_payload(snapshots: Path, spec: PayloadSpec) -> None:
    source = snapshot_source(spec.system, spec.arch)
    for name in snapshot_names(spec.system, spec.arch):
        if name in spec.faults.missing_snapshots:
            continue
        path = snapshots / name
        path.parent.mkdir(parents=True, exist_ok=True)
        source_path = source / name
        content = source_path.read_bytes()
        path.write_bytes(
            b"outdated snapshot" if name in spec.faults.stale_snapshots else content
        )


def zip_payload(source: Path, archive: Path) -> None:
    with zipfile.ZipFile(archive, "w") as bundle:
        for path in source.rglob("*"):
            if path.is_file():
                bundle.write(path, path.relative_to(source))


def create_sources(system: str, arch: str) -> None:
    for extension in names(TAG, system, arch):
        source = Path("dist", f"source.{extension.rsplit('.', 1)[-1]}")
        source.parent.mkdir(parents=True, exist_ok=True)
        if extension.endswith(".zip"):
            payload = Path("dist/zip-payload")
            write_payload(payload, system, arch)
            zip_payload(payload, source)
        else:
            source.write_bytes(b"fabricated installer input")


@dataclass
class ProcessRecorder:
    system: str
    arch: str
    calls: list[tuple[tuple, dict]] = field(default_factory=list)
    runner_binary_exists: list[bool] = field(default_factory=list)

    def run(
        self, command: list[str | Path], **options: object
    ) -> subprocess.CompletedProcess[str]:
        self.calls.append((tuple(command), dict(options)))
        if command[0] == "pkgutil":
            write_payload(Path(command[3]), self.system, self.arch)
        elif command[0] == "msiexec":
            target = Path(command[4].removeprefix("TARGETDIR="))
            write_payload(target, self.system, self.arch)
        elif command[0] == "powershell.exe":
            label = "x64" if self.arch == "x86_64" else "Arm64"
            return subprocess.CompletedProcess(command, 0, stdout=f"{label};1033\n")
        elif command[0] == "bun":
            self.runner_binary_exists.append(Path(command[2]).is_file())
        return subprocess.CompletedProcess(command, 0)


def assert_receipt_contract(
    testcase: unittest.TestCase, system: str, arch: str, expected_count: int
) -> None:
    expected_names = names(TAG, system, arch)
    staged = Path("target/weekly")
    receipt_path = staged / f"{system}-{arch}.json"
    receipts = json.loads(receipt_path.read_text(encoding="utf-8"))
    testcase.assertEqual({item["name"] for item in receipts}, expected_names)
    testcase.assertEqual(len(receipts), expected_count)
    for receipt in receipts:
        testcase.assertEqual(receipt["platform"], system)
        testcase.assertEqual(receipt["arch"], arch)
        testcase.assertEqual(receipt["commit"], SHA)
        testcase.assertIs(receipt["smoke"], True)
        testcase.assertEqual(receipt["checksum"], digest(staged / receipt["name"]))


def assert_extraction_contract(
    testcase: unittest.TestCase, calls: list[tuple], expected_count: int
) -> None:
    commands = [command for command, _ in calls if command[0] in {"pkgutil", "msiexec"}]
    testcase.assertEqual(len(commands), expected_count)
    if expected_count == 0:
        return
    command = commands[0]
    if command[0] == "pkgutil":
        testcase.assertEqual(command[:2], ("pkgutil", "--expand-full"))
        testcase.assertTrue(str(command[2]).endswith(".pkg"))
        testcase.assertEqual(command[3].name, "expanded")
        testcase.assertEqual(len(command), 4)
    else:
        testcase.assertEqual(command[:2], ("msiexec", "/a"))
        testcase.assertEqual(command[3], "/qn")
        testcase.assertTrue(str(command[2]).endswith(".msi"))
        testcase.assertTrue(command[4].startswith("TARGETDIR="))
        testcase.assertEqual(len(command), 5)


def assert_smoke_contract(
    testcase: unittest.TestCase,
    system: str,
    recorder: ProcessRecorder,
    expected_count: int,
) -> None:
    commands = [command for command, _ in recorder.calls if command[0] == "bun"]
    testcase.assertEqual(len(commands), expected_count)
    for command in commands:
        testcase.assertEqual(command[:2], ("bun", "test/e2e/weekly-smoke.ts"))
        testcase.assertEqual(len(command), 3)
        testcase.assertEqual(
            Path(command[2]).name, "Hyper" if system == "macos" else "Hyper.exe"
        )
    testcase.assertEqual(recorder.runner_binary_exists, [True] * expected_count)
    for command, kwargs in recorder.calls:
        expected = {"check": True, "timeout": 600}
        if command[0] == "powershell.exe":
            expected.update(capture_output=True, text=True)
        testcase.assertEqual(kwargs, expected)


class DesktopStaging(unittest.TestCase):
    def test_pkg_msi_and_zip_stage_both_architectures_with_exact_smoke_inputs(
        self,
    ) -> None:
        cases = (
            ("macos", "x86_64", ("pkg",)),
            ("macos", "aarch64", ("pkg",)),
            ("windows", "x86_64", ("msi", "zip")),
            ("windows", "aarch64", ("zip",)),
        )
        for system, arch, extensions in cases:
            with (
                self.subTest(system=system, arch=arch),
                TemporaryDirectory() as folder,
                chdir(folder),
            ):
                write_snapshot_sources(system, arch)
                create_sources(system, arch)
                recorder = ProcessRecorder(system, arch)
                reader = pkg_architectures if system == "macos" else None
                native.stage(TAG, native_context(system, arch, recorder.run), reader)
                assert_receipt_contract(self, system, arch, len(extensions))
                extraction_count = int("pkg" in extensions or "msi" in extensions)
                assert_extraction_contract(self, recorder.calls, extraction_count)
                assert_smoke_contract(self, system, recorder, len(extensions))


class DesktopPayloadRejections(unittest.TestCase):
    def assert_zip_rejected(self, arch: str, **payload_options: object) -> list[tuple]:
        with TemporaryDirectory() as folder, chdir(folder):
            write_snapshot_sources("windows", arch)
            payload = Path("payload")
            write_payload(payload, "windows", arch, PayloadFaults(**payload_options))
            package = Path("fixture.zip")
            zip_payload(payload, package)
            calls = []

            def process(
                command: list[str | Path], **options: object
            ) -> subprocess.CompletedProcess[str]:
                calls.append((tuple(command), options))
                raise AssertionError("The zip preflight must not execute a process")

            with self.assertRaises(ValueError):
                native.smoke(
                    package.resolve(), native_context("windows", arch, process)
                )
            return [args for args, _ in calls]

    def test_missing_and_malformed_desktop_components_fail_before_launch(self) -> None:
        for options in (
            {"missing": frozenset({"binary"})},
            {"missing": frozenset({"pty"})},
            {"missing": frozenset({"bun"})},
            {"malformed": frozenset({"binary"})},
            {"malformed": frozenset({"pty"})},
            {"malformed": frozenset({"bun"})},
            {"wrong_arch": frozenset({"pty"})},
            {"wrong_arch": frozenset({"bun"})},
            {"missing_snapshots": frozenset({"snapshot_blob.bin"})},
            {"stale_snapshots": frozenset({"v8_context_snapshot.bin"})},
        ):
            with self.subTest(options=options):
                self.assertEqual(self.assert_zip_rejected("x86_64", **options), [])

    def test_bad_pe_signature_is_rejected_before_launch(self) -> None:
        calls = self.assert_zip_rejected("aarch64", malformed=frozenset({"binary"}))
        self.assertEqual(calls, [])

    def test_pkg_without_metadata_still_checks_every_packaged_macho(self) -> None:
        system = "macos"
        arch = "aarch64"
        with TemporaryDirectory() as folder, chdir(folder):
            write_snapshot_sources(system, arch)
            payload = Path("pkg-payload")
            write_payload(
                payload, system, arch, PayloadFaults(wrong_arch=frozenset({"bun"}))
            )
            app = native_context(system, arch, lambda *_args, **_kwargs: None)
            with (
                patch.object(native, "verify_snapshots"),
                self.assertRaisesRegex(ValueError, "Wrong architecture.*bun"),
            ):
                native.verify_package_contents(
                    payload, native.InstallerMetadata(None), app
                )

    def test_native_header_decoding_covers_macos_and_windows_architectures(
        self,
    ) -> None:
        with TemporaryDirectory() as folder:
            path = Path(folder, "binary")
            for system in ("macos", "windows"):
                for arch in ("x86_64", "aarch64"):
                    with self.subTest(system=system, arch=arch):
                        path.write_bytes(binary_header(system, arch))
                        self.assertEqual(native.architecture(path, system), arch)
                path.write_bytes(b"not an executable")
                with self.assertRaises(ValueError):
                    native.architecture(path, system)


class DesktopCommandFailures(unittest.TestCase):
    def test_failed_msi_smoke_does_not_write_receipts(self) -> None:
        system = "windows"
        arch = "x86_64"
        with TemporaryDirectory() as folder, chdir(folder):
            write_snapshot_sources(system, arch)
            create_sources(system, arch)
            calls = []

            def process(
                *args: object, **kwargs: object
            ) -> subprocess.CompletedProcess[str]:
                command = args[0]
                calls.append((tuple(command), kwargs))
                if command[0] == "msiexec":
                    target = Path(command[4].removeprefix("TARGETDIR="))
                    write_payload(target, system, arch)
                    return subprocess.CompletedProcess(command, 0)
                if command[0] == "powershell.exe":
                    return subprocess.CompletedProcess(command, 0, stdout="x64;1033\n")
                raise subprocess.CalledProcessError(1, command)

            with self.assertRaises(subprocess.CalledProcessError):
                native.stage(TAG, native_context(system, arch, process))

            self.assertEqual(calls[-1][0][:2], ("bun", "test/e2e/weekly-smoke.ts"))
            for command, kwargs in calls:
                expected = {"check": True, "timeout": 600}
                if command[0] == "powershell.exe":
                    expected.update(capture_output=True, text=True)
                self.assertEqual(kwargs, expected)
            self.assertFalse(Path("target/weekly/windows-x86_64.json").exists())


if __name__ == "__main__":
    unittest.main()
