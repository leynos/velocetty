"""Specify reversible host-only staging for the packaged ConPTY helpers."""

import unittest
from pathlib import Path
from tempfile import TemporaryDirectory

import stage_conpty


def pe_image(machine: int) -> bytes:
    """Build the minimal PE header fields read by the native verifier."""
    dos_header = b"MZ" + bytes(58) + (64).to_bytes(4, "little")
    return dos_header + b"PE\0\0" + machine.to_bytes(2, "little")


class ConPTYStaging(unittest.TestCase):
    def setUp(self) -> None:
        self.temporary = TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name)
        self.version = "1.23.251008001"
        self.conpty_root = (
            self.root
            / "dist/app/node_modules/node-pty/third_party/conpty"
            / self.version
        )
        self.write_architecture("win10-x64", 0x8664)
        self.write_architecture("win10-arm64", 0xAA64)

    def write_architecture(self, folder: str, machine: int) -> None:
        helpers = self.conpty_root / folder
        helpers.mkdir(parents=True, exist_ok=True)
        image = pe_image(machine)
        for name in stage_conpty.REQUIRED_HELPERS:
            (helpers / name).write_bytes(image + name.encode())

    def assert_staged_architecture(self, arch: str, host: str, foreign: str) -> None:
        original = {
            name: (self.conpty_root / foreign / name).read_bytes()
            for name in stage_conpty.REQUIRED_HELPERS
        }

        destination = stage_conpty.stage_conpty(arch, self.root)

        self.assertEqual(
            destination,
            self.root / "target/conpty-excluded" / self.version / foreign,
        )
        self.assertTrue((self.conpty_root / host).is_dir())
        self.assertFalse((self.conpty_root / foreign).exists())
        self.assertEqual(
            {
                name: (destination / name).read_bytes()
                for name in stage_conpty.REQUIRED_HELPERS
            },
            original,
        )

    def test_x64_package_keeps_x64_helpers_and_moves_arm64_helpers(self) -> None:
        self.assert_staged_architecture("x64", "win10-x64", "win10-arm64")

    def test_arm64_package_keeps_arm64_helpers_and_moves_x64_helpers(self) -> None:
        self.assert_staged_architecture("arm64", "win10-arm64", "win10-x64")

    def test_wrong_foreign_architecture_fails_before_moving_either_folder(self) -> None:
        foreign = self.conpty_root / "win10-arm64"
        (foreign / "OpenConsole.exe").write_bytes(pe_image(0x8664))

        with self.assertRaisesRegex(ValueError, "Wrong architecture"):
            stage_conpty.stage_conpty("x64", self.root)

        self.assertTrue((self.conpty_root / "win10-x64").is_dir())
        self.assertTrue(foreign.is_dir())
        self.assertFalse((self.root / "target/conpty-excluded").exists())

    def test_missing_required_helper_fails_before_moving_foreign_folder(self) -> None:
        (self.conpty_root / "win10-x64" / "conpty.dll").unlink()

        with self.assertRaisesRegex(ValueError, "Unexpected ConPTY helper files"):
            stage_conpty.stage_conpty("x64", self.root)

        self.assertTrue((self.conpty_root / "win10-arm64").is_dir())
        self.assertFalse((self.root / "target/conpty-excluded").exists())

    def test_existing_quarantine_destination_fails_without_overwriting_it(self) -> None:
        destination = (
            self.root / "target/conpty-excluded" / self.version / "win10-arm64"
        )
        destination.mkdir(parents=True)
        marker = destination / "keep-me"
        marker.write_text("existing data")

        with self.assertRaisesRegex(ValueError, "destination already exists"):
            stage_conpty.stage_conpty("x64", self.root)

        self.assertEqual(marker.read_text(), "existing data")
        self.assertTrue((self.conpty_root / "win10-arm64").is_dir())

    def test_unknown_architecture_fails_without_touching_package_tree(self) -> None:
        with self.assertRaisesRegex(ValueError, "Unsupported Windows architecture"):
            stage_conpty.stage_conpty("x86", self.root)

        self.assertTrue((self.conpty_root / "win10-x64").is_dir())
        self.assertTrue((self.conpty_root / "win10-arm64").is_dir())


if __name__ == "__main__":
    unittest.main()
