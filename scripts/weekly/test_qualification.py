"""Exercise strict weekly installer qualification validation with local fixtures."""

import json
import unittest
from contextlib import redirect_stdout
from dataclasses import asdict
from hashlib import sha256
from io import StringIO
from pathlib import Path
from tempfile import TemporaryDirectory

from policy import ARCHES, FORMATS, Package, names
from qualification import main, validate_qualification

TAG = "weekly-2026-12-28"
PREVIOUS_TAG = "weekly-2026-12-21"
COMMIT = "a" * 40


class Qualification(unittest.TestCase):
    """Build six package-target fixtures without invoking an installer."""

    def setUp(self):
        self.temporary = TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name)
        self.package_root = self.root / "packages"
        self.evidence_root = self.root / "evidence"
        self.evidence_root.mkdir()
        self.records = self._write_packages_and_evidence()

    def _write_packages_and_evidence(self):
        self.package_root.mkdir()
        records = {}
        for platform in FORMATS:
            for arch in ARCHES:
                target_root = self.package_root / f"{platform}-{arch}"
                target_root.mkdir()
                package_records = []
                for name in sorted(names(TAG, platform, arch)):
                    package_path = target_root / name
                    package_path.write_bytes(f"{platform}-{arch}-{name}".encode())
                    checksum = sha256(package_path.read_bytes()).hexdigest()
                    package_records.append(
                        asdict(Package(name, platform, arch, COMMIT, checksum, True))
                    )
                receipt_name = f"{platform}-{arch}.json"
                (target_root / receipt_name).write_text(
                    json.dumps(package_records), encoding="utf-8"
                )
                installer = next(
                    item
                    for item in package_records
                    if item["name"].endswith(self._extension(platform))
                )
                record = {
                    "tag": TAG,
                    "commit": COMMIT,
                    "platform": platform,
                    "arch": arch,
                    "previous_tag": PREVIOUS_TAG,
                    "installed": True,
                    "removed": True,
                    "upgraded_from": "4.0.0-weekly-20261221",
                    "upgrade_succeeded": True,
                    "pty_smoke": True,
                    "signature": {
                        "state": "unsigned",
                        "disclosure": "Unsigned in qualification.",
                    },
                    "installer": {
                        "name": installer["name"],
                        "sha256": installer["checksum"],
                    },
                }
                records[receipt_name] = record
                self._write_evidence(receipt_name, record)
        return records

    @staticmethod
    def _extension(platform):
        return {"linux": ".rpm", "windows": ".msi", "macos": ".pkg"}[platform]

    def _write_evidence(self, name, record):
        (self.evidence_root / name).write_text(json.dumps(record), encoding="utf-8")

    def _validate(self):
        return validate_qualification(
            TAG, COMMIT, self.package_root, self.evidence_root
        )

    def _replace_record(self, filename, **changes):
        changed = {**self.records[filename], **changes}
        self._write_evidence(filename, changed)

    def test_six_target_records_match_uploaded_installers(self):
        records = self._validate()
        self.assertEqual(len(records), 6)
        self.assertEqual(
            {(record.platform, record.arch) for record in records},
            {(platform, arch) for platform in FORMATS for arch in ARCHES},
        )
        linux = next(record for record in records if record.platform == "linux")
        self.assertTrue(
            linux.installed
            and linux.removed
            and linux.upgrade_succeeded
            and linux.pty_smoke
        )
        self.assertTrue(linux.installer_name.endswith(".rpm"))

    def test_cli_accepts_the_agreed_tag_commit_and_directory_arguments(self):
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
            f"Validated 6 installer qualification targets for {TAG}\n",
        )

    def test_signed_receipt_keeps_verification_details_in_disclosure(self):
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

    def test_missing_or_extra_target_file_fails_closed(self):
        (self.evidence_root / "linux-x86_64.json").unlink()
        with self.assertRaisesRegex(ValueError, "exactly six target files"):
            self._validate()
        self._write_evidence("linux-x86_64.json", self.records["linux-x86_64.json"])
        self._write_evidence("unexpected.json", self.records["linux-x86_64.json"])
        with self.assertRaisesRegex(ValueError, "exactly six target files"):
            self._validate()

    def test_duplicate_json_keys_are_rejected(self):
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

    def test_wrong_target_commit_or_package_metadata_fails(self):
        filename = "windows-x86_64.json"
        for changes, message in (
            ({"tag": "weekly-2026-12-21"}, "Wrong weekly tag"),
            ({"commit": "b" * 40}, "Wrong commit"),
            ({"arch": "aarch64"}, "Wrong target filename"),
            (
                {"installer": {"name": "wrong.msi", "sha256": "a" * 64}},
                "Wrong installer package",
            ),
            (
                {
                    "installer": {
                        **self.records[filename]["installer"],
                        "sha256": "0" * 64,
                    }
                },
                "differs from package upload",
            ),
        ):
            with self.subTest(message=message):
                self._write_evidence(filename, self.records[filename])
                self._replace_record(filename, **changes)
                with self.assertRaisesRegex(ValueError, message):
                    self._validate()

    def test_previous_monday_and_upgrade_version_are_required(self):
        filename = "linux-aarch64.json"
        self._replace_record(filename, previous_tag="weekly-2026-12-14")
        with self.assertRaisesRegex(ValueError, "previous Monday tag"):
            self._validate()
        self._write_evidence(filename, self.records[filename])
        self._replace_record(filename, upgraded_from="   ")
        with self.assertRaisesRegex(ValueError, "upgraded_from"):
            self._validate()

    def test_install_remove_upgrade_and_pty_results_must_be_true_booleans(self):
        filename = "linux-x86_64.json"
        for field in ("installed", "removed", "upgrade_succeeded", "pty_smoke"):
            for invalid in (False, "true"):
                with self.subTest(field=field, invalid=invalid):
                    self._write_evidence(filename, self.records[filename])
                    self._replace_record(filename, **{field: invalid})
                    with self.assertRaisesRegex(ValueError, "Qualification failed"):
                        self._validate()

    def test_signature_state_and_nonempty_disclosure_are_required(self):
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

    def test_package_changed_after_receipt_fails_exact_digest_check(self):
        package = next(self.package_root.rglob("*.rpm"))
        package.write_bytes(b"changed after receipt")
        with self.assertRaisesRegex(ValueError, "Checksum mismatch"):
            self._validate()


if __name__ == "__main__":
    unittest.main()
