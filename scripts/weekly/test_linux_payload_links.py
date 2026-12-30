"""Required Linux files must belong to the extracted package."""

import sys
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

import native
import native_payload
from test_native import context, linux_payload, never_process


@unittest.skipUnless(sys.platform == "linux", "Requires Linux filesystem semantics")
class RequiredLinuxFiles(unittest.TestCase):
    def test_external_files_cannot_supply_the_required_payload(self) -> None:
        for name in (
            "hyper",
            "hyper-electron",
            "chrome-sandbox",
            "resources/bin/hyper-launch",
            "resources/bin/hyper-start.mjs",
            "resources/bin/hyper-ozone.mjs",
            "resources/bin/bun",
            "pty.node",
        ):
            with self.subTest(name=name), TemporaryDirectory() as folder:
                root = Path(folder) / "package"
                linux_payload(root, True)
                required = root / name
                outside = required.rename(Path(folder) / "outside")
                required.symlink_to(outside)
                app = context(root, "linux", "x86_64", never_process)
                with (
                    patch.object(native_payload, "verify_snapshots"),
                    self.assertRaisesRegex(ValueError, "inaccessible Linux file"),
                ):
                    native.verify_package_contents(
                        root, native.InstallerMetadata(None), app
                    )
