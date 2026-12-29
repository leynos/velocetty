"""Exercise strict installer and portable weekly qualification with local fixtures."""

import json
import unittest
from contextlib import redirect_stdout
from dataclasses import asdict
from hashlib import sha256
from io import StringIO
from pathlib import Path
from tempfile import TemporaryDirectory

from policy import ARCHES, FORMATS, Package, names
from qualification import (
    TargetEvidence,
    installed_version_order,
    parse_target_evidence,
    validate_qualification,
)
from qualification_cli import main
from qualification_io import load_qualification_inputs
from qualification_policy import PortableEvidence

TAG = "weekly-2026-12-28"
PREVIOUS_TAG = "weekly-2026-12-21"
COMMIT = "a" * 40


class Qualification(unittest.TestCase):
    """Build six package-target fixtures without invoking an installer."""

    def setUp(self) -> None:
        self.temporary = TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name)
        self.package_root = self.root / "packages"
        self.evidence_root = self.root / "evidence"
        self.evidence_root.mkdir()
        self.package_hashes: dict[str, str] = {}
        self.records = self._write_packages_and_evidence()

    def _write_packages_and_evidence(self) -> dict[str, dict[str, object]]:
        self.package_root.mkdir()
        records = {}
        for platform in FORMATS:
            for arch in ARCHES:
                target_root = self.package_root / f"{platform}-{arch}"
                target_root.mkdir()
                package_records: list[Package] = []
                for name in sorted(names(TAG, platform, arch)):
                    package_path = target_root / name
                    package_path.write_bytes(f"{platform}-{arch}-{name}".encode())
                    checksum = sha256(package_path.read_bytes()).hexdigest()
                    self.package_hashes[name] = checksum
                    package_records.append(
                        Package(name, platform, arch, COMMIT, checksum, True)
                    )
                receipt_name = f"{platform}-{arch}.json"
                (target_root / receipt_name).write_text(
                    json.dumps([asdict(package) for package in package_records]),
                    encoding="utf-8",
                )
                installer = next(
                    item
                    for item in package_records
                    if item.name.endswith(self._extension(platform, arch))
                )
                record = self._fixture_record(platform, arch, installer)
                records[receipt_name] = record
                self._write_evidence(receipt_name, record)
        return records

    @staticmethod
    def _fixture_record(
        platform: str, arch: str, installer: Package
    ) -> dict[str, object]:
        package = {"name": installer.name, "sha256": installer.checksum}
        common = {
            "tag": TAG,
            "commit": COMMIT,
            "platform": platform,
            "arch": arch,
            "previous_tag": PREVIOUS_TAG,
            "signature": {
                "state": "unsigned",
                "disclosure": "Unsigned in qualification.",
            },
            "pty_smoke": True,
        }
        if platform == "windows" and arch == "aarch64":
            return {
                **common,
                "delivery": "portable",
                "extracted": True,
                "cleaned_up": True,
                "launch_succeeded": True,
                "package": package,
            }
        suffix = "4.0.0-weekly-202612" if platform == "linux" else "26.12."
        return {
            **common,
            "delivery": "installer",
            "installed": True,
            "removed": True,
            "upgraded_from": suffix + "21",
            "upgraded_to": suffix + "28",
            "upgrade_succeeded": True,
            "installer": package,
        }

    @staticmethod
    def _extension(platform: str, arch: str) -> str:
        if platform == "windows" and arch == "aarch64":
            return ".zip"
        return {"linux": ".rpm", "windows": ".msi", "macos": ".pkg"}[platform]

    def _write_evidence(self, name: str, record: dict[str, object]) -> None:
        (self.evidence_root / name).write_text(json.dumps(record), encoding="utf-8")

    def _validate(self) -> tuple[TargetEvidence, ...]:
        package_hashes, records = load_qualification_inputs(
            TAG, COMMIT, self.package_root, self.evidence_root
        )
        return validate_qualification(TAG, COMMIT, package_hashes, records)

    def test_domain_validator_accepts_parsed_records_and_package_hashes(self) -> None:
        records = tuple(
            parse_target_evidence(filename, data, TAG, COMMIT)
            for filename, data in sorted(self.records.items())
        )
        qualified = validate_qualification(TAG, COMMIT, self.package_hashes, records)

        self.assertEqual(len(qualified), 6)
        self.assertEqual(
            {(record.platform, record.arch) for record in qualified},
            {(platform, arch) for platform in FORMATS for arch in ARCHES},
        )

    @staticmethod
    def _target_record(
        records: tuple[TargetEvidence, ...], platform: str, arch: str | None = None
    ) -> TargetEvidence:
        return next(
            record
            for record in records
            if record.platform == platform and (arch is None or record.arch == arch)
        )

    def _replace_record(self, filename: str, **changes: object) -> None:
        changed = {**self.records[filename], **changes}
        self._write_evidence(filename, changed)

    def test_receipts_cover_all_six_upload_targets(self) -> None:
        records = self._validate()
        self.assertEqual(len(records), 6)
        self.assertEqual(
            {(record.platform, record.arch) for record in records},
            {(platform, arch) for platform in FORMATS for arch in ARCHES},
        )

    def test_linux_receipt_proves_installer_lifecycle_and_pty_smoke(self) -> None:
        linux = self._target_record(self._validate(), "linux")
        self.assertTrue(
            linux.installed
            and linux.removed
            and linux.upgrade_succeeded
            and linux.pty_smoke
        )
        self.assertTrue(linux.installer_name.endswith(".rpm"))

    def test_windows_arm64_receipt_proves_portable_smoke_without_installer_claims(
        self,
    ) -> None:
        portable = self._target_record(self._validate(), "windows", "aarch64")
        self.assertIsInstance(portable, PortableEvidence)
        self.assertEqual(portable.delivery, "portable")
        self.assertTrue(
            portable.extracted
            and portable.cleaned_up
            and portable.launch_succeeded
            and portable.pty_smoke
        )
        self.assertTrue(portable.package_name.endswith(".zip"))
        self.assertFalse(hasattr(portable, "upgrade_succeeded"))

    def test_cli_accepts_the_agreed_tag_commit_and_directory_arguments(self) -> None:
        output = StringIO()
        with redirect_stdout(output):
            main(
                [
                    TAG,
                    COMMIT,
                    str(self.package_root),
                    str(self.evidence_root),
                ]
            )
        self.assertEqual(
            output.getvalue(),
            f"Validated 6 package qualification targets for {TAG}\n",
        )

    def test_signed_receipt_keeps_verification_details_in_disclosure(self) -> None:
        filename = "macos-aarch64.json"
        self._replace_record(
            filename,
            signature={
                "state": "signed",
                "disclosure": "Verified with codesign and recorded identity.",
            },
        )
        record = next(
            item
            for item in self._validate()
            if item.platform == "macos" and item.arch == "aarch64"
        )
        self.assertEqual(record.signature_state, "signed")
        self.assertIn("codesign", record.disclosure)

    def test_missing_or_extra_target_file_fails_closed(self) -> None:
        (self.evidence_root / "linux-x86_64.json").unlink()
        with self.assertRaisesRegex(ValueError, "exactly six target files"):
            self._validate()
        self._write_evidence("linux-x86_64.json", self.records["linux-x86_64.json"])
        self._write_evidence("unexpected.json", self.records["linux-x86_64.json"])
        with self.assertRaisesRegex(ValueError, "exactly six target files"):
            self._validate()

    def test_duplicate_json_keys_are_rejected(self) -> None:
        path = self.evidence_root / "linux-x86_64.json"
        path.write_text(
            path.read_text(encoding="utf-8").replace(
                '"tag": "weekly-2026-12-28",',
                '"tag": "weekly-2026-12-28", "tag": "weekly-2026-12-28",',
                1,
            ),
            encoding="utf-8",
        )
        with self.assertRaisesRegex(ValueError, "Duplicate JSON key: tag"):
            self._validate()

    def test_wrong_target_commit_or_package_metadata_fails(self) -> None:
        filename = "windows-x86_64.json"
        installer = self.records[filename]["installer"]
        if not isinstance(installer, dict):
            self.fail("Expected an installer receipt")
        for changes, message in (
            ({"tag": "weekly-2026-12-21"}, "Wrong weekly tag"),
            ({"commit": "b" * 40}, "Wrong commit"),
            ({"platform": "macos"}, "Wrong target filename"),
            (
                {"installer": {"name": "wrong.msi", "sha256": "a" * 64}},
                "Wrong package for target",
            ),
            (
                {
                    "installer": {
                        **installer,
                        "sha256": "0" * 64,
                    }
                },
                "Package digest differs from upload",
            ),
        ):
            with self.subTest(message=message):
                self._write_evidence(filename, self.records[filename])
                self._replace_record(filename, **changes)
                with self.assertRaisesRegex(ValueError, message):
                    self._validate()

    def test_previous_monday_and_upgrade_version_are_required(self) -> None:
        filename = "linux-aarch64.json"
        self._replace_record(filename, previous_tag="weekly-2026-12-14")
        with self.assertRaisesRegex(ValueError, "previous Monday tag"):
            self._validate()
        self._write_evidence(filename, self.records[filename])
        self._replace_record(filename, upgraded_from="   ")
        with self.assertRaisesRegex(ValueError, "upgraded_from"):
            self._validate()

    def test_observed_current_version_must_be_newer(self) -> None:
        filename = "linux-aarch64.json"
        self._replace_record(filename, upgraded_to="4.0.0-weekly-20261214")
        with self.assertRaisesRegex(ValueError, "not newer"):
            self._validate()
        self._write_evidence(filename, self.records[filename])
        self._replace_record(filename, upgraded_to="4.0.0-weekly-20270104")
        with self.assertRaisesRegex(ValueError, "Current installed version differs"):
            self._validate()
        self._write_evidence(filename, self.records[filename])
        self._replace_record(filename, upgraded_to="4.0.0-weekly-20261221")
        with self.assertRaisesRegex(ValueError, "not newer"):
            self._validate()

    def test_installed_version_order_parses_each_native_format(self) -> None:
        for platform, old, current in (
            ("linux", "4.0.0~weekly.20261221", "4.0.0~weekly.20261228"),
            ("macos", "26.12.21", "26.12.28"),
            ("windows", "26.12.21.0", "26.12.28.1"),
        ):
            with self.subTest(platform=platform):
                self.assertEqual(installed_version_order(platform, old), (2026, 12, 21))
                self.assertEqual(
                    installed_version_order(platform, current), (2026, 12, 28)
                )

    def test_install_remove_upgrade_and_pty_results_must_be_true_booleans(self) -> None:
        filename = "linux-x86_64.json"
        for field in ("installed", "removed", "upgrade_succeeded", "pty_smoke"):
            for invalid in (False, "true"):
                with self.subTest(field=field, invalid=invalid):
                    self._write_evidence(filename, self.records[filename])
                    self._replace_record(filename, **{field: invalid})
                    with self.assertRaisesRegex(ValueError, "Qualification failed"):
                        self._validate()

    def test_portable_target_is_not_misreported_as_an_installer_upgrade(self) -> None:
        filename = "windows-aarch64.json"
        original = self.records[filename]
        for changes, message in (
            ({"delivery": "installer"}, "Wrong delivery kind"),
            ({"extracted": False}, "Qualification failed"),
            ({"cleaned_up": False}, "Qualification failed"),
            ({"launch_succeeded": False}, "Qualification failed"),
            ({"upgrade_succeeded": True}, "unexpected fields"),
            (
                {"package": {"name": "wrong.msi", "sha256": "a" * 64}},
                "Wrong package for target",
            ),
        ):
            with self.subTest(message=message):
                self._write_evidence(filename, original)
                self._replace_record(filename, **changes)
                with self.assertRaisesRegex(ValueError, message):
                    self._validate()

    def test_signature_state_and_nonempty_disclosure_are_required(self) -> None:
        filename = "macos-x86_64.json"
        for signature in (
            {"state": "unknown", "disclosure": "details"},
            {"state": "unsigned", "disclosure": " "},
            {"state": "unsigned"},
        ):
            with self.subTest(signature=signature):
                self._write_evidence(filename, self.records[filename])
                self._replace_record(filename, signature=signature)
                with self.assertRaises(ValueError):
                    self._validate()

    def test_package_changed_after_receipt_fails_exact_digest_check(self) -> None:
        package = next(self.package_root.rglob("*.rpm"))
        package.write_bytes(b"changed after receipt")
        with self.assertRaisesRegex(ValueError, "Checksum mismatch"):
            self._validate()


if __name__ == "__main__":
    unittest.main()
