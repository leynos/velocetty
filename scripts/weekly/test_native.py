"""Exercise native staging and package preflight through injected process ports."""

import subprocess
import sys
import tarfile
import unittest
import zipfile
from functools import partial
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

import native
import native_payload
from artifacts import digest, read_receipt
from macos_installer import pkg_architectures
from test_policy import SHA, TAG


def context(
    root: Path, system: str, arch: str, process: native.ProcessRunner
) -> native.NativeContext:
    paths = native.NativePaths(
        root / "cache",
        root / "dist",
        root / "target/weekly",
        root / "node_modules/electron/dist",
    )
    return native.NativeContext(system, arch, native.Runner(SHA, arch), paths, process)


def completed(
    command: list[str | Path], stdout: str = ""
) -> subprocess.CompletedProcess[str]:
    return subprocess.CompletedProcess(command, 0, stdout=stdout)


def linux_payload(root: Path, wrapped: bool) -> Path:
    """Model both Linux layouts with native helpers and an executable entry."""
    entry = root / "hyper"
    helpers = root / "resources/bin"
    helpers.mkdir(parents=True)
    elf = b"\x7fELF\x02\x01" + bytes(12) + (62).to_bytes(2, "little")
    for binary in (helpers / "bun", root / "pty.node", root / "chrome-sandbox", entry):
        binary.write_bytes(elf)
        binary.chmod(0o755)
    if wrapped:
        entry.rename(root / "hyper-electron")
        entry.write_text('#!/bin/sh\nexec ./hyper-electron "$@"\n')
        entry.chmod(0o755)
        (helpers / "hyper-launch").write_bytes(entry.read_bytes())
        for name in ("hyper-start.mjs", "hyper-ozone.mjs"):
            (helpers / name).write_text("export {};")
    return entry


def zip_tree(root: Path, archive: Path) -> None:
    with zipfile.ZipFile(archive, "w") as bundle:
        for path in root.rglob("*"):
            if path.is_file():
                bundle.write(path, path.relative_to(root))


class LinuxStaging(unittest.TestCase):
    def test_native_archive_uses_matching_electron_builder_tree(self) -> None:
        for arch, expected in (("x86_64", "x64"), ("aarch64", "arm64")):
            with self.subTest(arch=arch), TemporaryDirectory() as folder:
                root = Path(folder)
                paths = native.NativePaths(
                    root / "cache",
                    root / "dist",
                    root / "target/weekly",
                    root / "node_modules/electron/dist",
                )
                for tree_name, label in (
                    ("linux-unpacked", "x64"),
                    ("linux-arm64-unpacked", "arm64"),
                ):
                    tree = paths.dist / tree_name
                    tree.mkdir(parents=True)
                    (tree / "hyper").write_text(label)
                (paths.dist / f"Hyper-test-{expected}.rpm").write_text(expected)

                def process(
                    command: list[str | Path], **options: object
                ) -> subprocess.CompletedProcess[str]:
                    self.assertEqual(options, {"check": True, "timeout": 600})
                    archive = Path(command[2])
                    source = Path(command[4])
                    with tarfile.open(archive, "w:gz") as payload:
                        payload.add(source, arcname=".")
                    return completed(command)

                app = context(root, "linux", arch, process)
                with patch.object(native, "smoke") as smoke:
                    native.stage(TAG, app)
                base = paths.weekly / f"Velocetty-{TAG}-linux-{arch}"
                archive = base.with_suffix(".tar.gz")
                with tarfile.open(archive) as payload:
                    binary = payload.extractfile("./hyper")
                    self.assertIsNotNone(binary)
                    self.assertEqual(binary.read(), expected.encode())
                smoke.assert_any_call(archive.resolve(), app)
                smoke.assert_any_call(base.with_suffix(".rpm").resolve(), app)
                receipt = paths.weekly / f"linux-{arch}.json"
                self.assertTrue(receipt.is_file())
                records = read_receipt(receipt)
                self.assertEqual(
                    {item.name for item in records},
                    {archive.name, base.with_suffix(".rpm").name},
                )
                self.assertEqual(len(records), 2)
                for item in records:
                    self.assertEqual(item.commit, SHA)
                    self.assertEqual(item.checksum, digest(paths.weekly / item.name))
                    self.assertTrue(item.smoke)

    def test_smoke_staged_binds_the_actual_job_and_file_contents(self) -> None:
        with TemporaryDirectory() as folder:
            root = Path(folder)
            job = context(root, "linux", "x86_64", lambda *_a, **_k: None)
            job = native.NativeContext(
                job.system,
                job.arch,
                native.Runner("b" * 40, job.arch),
                job.paths,
                job.process,
            )
            files = (root / "first.rpm", root / "second.tar.gz")
            for path in files:
                path.write_bytes(path.name.encode())
            with patch.object(native, "smoke") as smoke:
                records = native.smoke_staged(files, job)
            self.assertEqual(
                [call.args for call in smoke.call_args_list],
                [(path, job) for path in files],
            )
            self.assertEqual(
                [item.name for item in records], [path.name for path in files]
            )
            for item, path in zip(records, files, strict=True):
                self.assertEqual(item.commit, "b" * 40)
                self.assertEqual(item.checksum, digest(path))
                self.assertTrue(item.smoke)

    def test_receipt_is_not_written_when_any_staged_smoke_fails(self) -> None:
        with TemporaryDirectory() as folder:
            root = Path(folder)
            app = context(root, "linux", "x86_64", lambda *_args, **_kwargs: None)
            with (
                patch.object(native, "stage_packages", return_value=(root / "rpm",)),
                patch.object(
                    native, "smoke_staged", side_effect=ValueError("bad smoke")
                ),
                patch.object(native, "write_receipt") as write_receipt,
                self.assertRaisesRegex(ValueError, "bad smoke"),
            ):
                native.stage(TAG, app)
            write_receipt.assert_not_called()

    def test_weekly_workflow_passes_arch_without_renaming_linux_stage(self) -> None:
        root = Path(__file__).resolve().parents[2]
        workflow = (root / ".github/workflows/weekly.yml").read_text()
        self.assertNotIn("mv dist/linux-arm64-unpacked", workflow)
        self.assertIn('bun bin/package-linux.ts "$ARCH"', workflow)


@unittest.skipUnless(sys.platform == "linux", "Requires Linux executable permissions")
class LinuxPayloadChecks(unittest.TestCase):
    def check_payload(self, root: Path, wrapped: bool) -> Path:
        entry = linux_payload(root, wrapped)
        app = context(root, "linux", "x86_64", never_process)
        with patch.object(native_payload, "verify_snapshots") as verify:
            checked = native.verify_package_contents(
                root, native.InstallerMetadata(None), app
            )
        verify.assert_called_once_with(entry, app)
        return checked

    def test_preflight_checks_both_layouts_without_launching_linux(self) -> None:
        for wrapped in (False, True):
            with self.subTest(wrapped=wrapped), TemporaryDirectory() as folder:
                self.assertEqual(
                    self.check_payload(Path(folder), wrapped).name, "hyper"
                )

    def test_malformed_or_incomplete_payload_fails_before_launch(self) -> None:
        cases = (
            ("hyper", "permissions", "inaccessible Linux file"),
            ("hyper", "content", "Unexpected Linux launcher"),
            ("hyper-electron", "permissions", "inaccessible Linux file"),
            ("hyper-electron", "architecture", "Wrong architecture"),
            ("chrome-sandbox", "missing", "Missing or invalid packaged"),
            ("chrome-sandbox", "architecture", "Wrong architecture"),
            ("resources/bin/hyper-launch", "missing", "inaccessible Linux file"),
            ("resources/bin/hyper-start.mjs", "missing", "inaccessible Linux file"),
            ("resources/bin/hyper-ozone.mjs", "missing", "inaccessible Linux file"),
            ("pty.node", "architecture", "Wrong architecture"),
            ("resources/bin/bun", "architecture", "Wrong architecture"),
        )
        for name, problem, reason in cases:
            with (
                self.subTest(name=name, problem=problem),
                TemporaryDirectory() as folder,
            ):
                root = Path(folder)
                linux_payload(root, True)
                target = root / name
                if problem == "permissions":
                    target.chmod(0o644)
                elif problem == "architecture":
                    target.write_bytes(
                        target.read_bytes()[:18] + (183).to_bytes(2, "little")
                    )
                elif problem == "missing":
                    target.unlink()
                else:
                    target.write_text("#!/bin/sh\nexit 0\n")
                app = context(root, "linux", "x86_64", never_process)
                with (
                    patch.object(native_payload, "verify_snapshots"),
                    self.assertRaisesRegex(ValueError, reason),
                ):
                    native.verify_package_contents(
                        root, native.InstallerMetadata(None), app
                    )


class NativePayloads(unittest.TestCase):
    def test_discovers_platform_native_helpers_and_ignores_inactive_prebuilds(
        self,
    ) -> None:
        signatures = {
            "linux": b"\x7fELF\x02\x01" + bytes(12) + (62).to_bytes(2, "little"),
            "macos": b"\xcf\xfa\xed\xfe" + (0x100000C).to_bytes(4, "little"),
            "windows": (
                b"MZ" + bytes(58) + b"\x40\0\0\0PE\0\0" + (0xAA64).to_bytes(2, "little")
            ),
        }
        with TemporaryDirectory() as folder:
            root = Path(folder)
            for system, header in signatures.items():
                helper = root / system / "resources/bin/extra-helper"
                inactive = root / system / "resources/app/prebuilds/other.node"
                helper.parent.mkdir(parents=True)
                inactive.parent.mkdir(parents=True)
                helper.write_bytes(header)
                inactive.write_bytes(header)
                self.assertEqual(
                    native_payload.native_payloads(root / system, system), [helper]
                )
                with self.assertRaisesRegex(ValueError, "Wrong architecture"):
                    native_payload.check_architectures(
                        [helper], system, "aarch64" if system == "linux" else "x86_64"
                    )


class BinaryHeaders(unittest.TestCase):
    def test_native_machine_fields(self) -> None:
        with TemporaryDirectory() as folder:
            path = Path(folder, "helper")
            cases = (
                ("linux", b"\x7fELF\x02\x01" + bytes(12), (62, 183)),
                ("macos", b"\xcf\xfa\xed\xfe", (0x1000007, 0x100000C)),
                ("windows", b"MZ" + bytes(58) + b"\x40\0\0\0PE\0\0", (0x8664, 0xAA64)),
            )
            for system, prefix, codes in cases:
                for code, arch in zip(codes, ("x86_64", "aarch64"), strict=True):
                    path.write_bytes(prefix + code.to_bytes(4, "little"))
                    self.assertEqual(native.architecture(path, system), arch)
                for invalid in (b"garbage", prefix, prefix + bytes(4)):
                    path.write_bytes(invalid)
                    with self.assertRaises(ValueError):
                        native.architecture(path, system)
            path.write_bytes(b"MZ" + bytes(58) + b"\x40\0\0\0XX\0\0\x64\x86")
            with self.assertRaisesRegex(ValueError, "Missing PE header"):
                native.architecture(path, "windows")


class InstallerArchitecture(unittest.TestCase):
    def test_pkg_reader_is_an_explicit_native_boundary(self) -> None:
        with self.assertRaisesRegex(ValueError, "Missing macOS PKG metadata reader"):
            native.installer_architectures(
                Path("Velocetty.pkg"),
                "macos",
                Path("expanded"),
                native.PackageMetadataPorts(never_process),
            )

    def test_linux_and_msi_metadata_are_named_and_checked_by_preflight(self) -> None:
        cases = (
            (Path("Velocetty-weekly-x86_64.rpm"), "linux", "x86_64", "x86_64"),
            (Path("Velocetty-weekly-arm64.msi"), "windows", "aarch64", "Arm64;1033"),
            (Path("Velocetty-weekly-x86_64.deb"), "linux", "x86_64", "amd64"),
        )
        for package, system, expected, reported in cases:
            calls = []

            def record(
                calls: list[tuple],
                value: str,
                command: list[str | Path],
                **options: object,
            ) -> subprocess.CompletedProcess[str]:
                calls.append((command, options))
                return completed(command, value + "\n")

            process = partial(record, calls, reported)
            with self.subTest(package=package):
                result = native.installer_architectures(
                    package,
                    system,
                    Path("expanded"),
                    native.PackageMetadataPorts(process),
                )
                self.assertEqual(result.declared_architectures, frozenset({expected}))
                app = context(Path("."), system, expected, process)
                with self.assertRaisesRegex(ValueError, "Expected one packaged"):
                    native.verify_package_contents(Path("."), result, app)
            command = calls[0][0]
            if package.suffix == ".rpm":
                self.assertEqual(command[:3], ["rpm", "-qp", "--qf"])
            elif package.suffix == ".deb":
                self.assertEqual(command[:2], ["dpkg-deb", "-f"])
            else:
                self.assertEqual(
                    command[:3], ["powershell.exe", "-NoProfile", "-NonInteractive"]
                )

    def test_mismatches_unknown_labels_and_empty_pkg_metadata_fail_closed(self) -> None:
        for package, system, expected, reported in (
            (Path("Velocetty.rpm"), "linux", "x86_64", "aarch64"),
            (Path("Velocetty.msi"), "windows", "aarch64", "x64;1033"),
            (Path("Velocetty.rpm"), "linux", "x86_64", "riscv64"),
        ):
            app = context(Path("."), system, expected, never_process)
            with (
                self.subTest(package=package, reported=reported),
                TemporaryDirectory() as folder,
            ):
                if reported in {"riscv64"}:
                    with self.assertRaisesRegex(ValueError, "Unsupported installer"):
                        native.installer_architectures(
                            package,
                            system,
                            Path("expanded"),
                            native.PackageMetadataPorts(
                                lambda command, value=reported, **_: completed(
                                    command, value
                                )
                            ),
                        )
                    continue
                metadata = native.installer_architectures(
                    package,
                    system,
                    Path("expanded"),
                    native.PackageMetadataPorts(
                        lambda command, value=reported, **_: completed(command, value)
                    ),
                )
                with self.assertRaisesRegex(ValueError, "Wrong installer architecture"):
                    native.verify_package_contents(Path(folder), metadata, app)
        with TemporaryDirectory() as folder:
            package_root = Path(folder, "expanded")
            package_root.mkdir()
            distribution = package_root / "Distribution"
            distribution.write_text(
                '<installer-gui-script><options hostArchitectures="" />'
                "</installer-gui-script>",
                encoding="utf-8",
            )
            with self.assertRaisesRegex(ValueError, "Empty PKG hostArchitectures"):
                native.installer_architectures(
                    Path("Velocetty.pkg"),
                    "macos",
                    package_root,
                    native.PackageMetadataPorts(never_process, pkg_architectures),
                )

    def test_pkg_without_host_architectures_leaves_binary_headers_authoritative(
        self,
    ) -> None:
        with TemporaryDirectory() as folder:
            metadata = native.installer_architectures(
                Path("Velocetty.pkg"),
                "macos",
                Path(folder),
                native.PackageMetadataPorts(never_process, pkg_architectures),
            )
        self.assertIsNone(metadata.declared_architectures)


def never_process(*args: object, **kwargs: object) -> None:
    raise AssertionError(f"Unexpected process execution: {args}")


if __name__ == "__main__":
    unittest.main()
