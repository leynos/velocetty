"""Reject ambiguous weekly assets before opening the retention write path."""

import unittest
from dataclasses import replace
from unittest.mock import Mock

from policy import complete, retention, verify_assets, verify_complete
from publish import find
from release_fixtures import FakeReleases, checksum_content
from release_payload import parse_manifest, uploaded_digest
from release_ports import ReleaseReader
from retention import run_cleanup, verified_releases
from test_policy import TAG, release


class ReleaseEvidence(unittest.TestCase):
    def test_manifest_rejects_ambiguous_or_malformed_records(self) -> None:
        digest = "a" * 64
        record = f"{digest}  package.rpm\n"
        for content in (record * 2, f"{digest} package.rpm\n", "bad  package.rpm\n"):
            with self.subTest(content=content), self.assertRaises(ValueError):
                parse_manifest(content)

    def test_manifest_binds_original_content_even_for_identical_entries(self) -> None:
        record = "a" * 64 + "  package.rpm"
        first = parse_manifest(record)
        second = parse_manifest(record + "\n")
        self.assertEqual(first.entries, {"package.rpm": "a" * 64})
        self.assertEqual(first.entries, second.entries)
        self.assertNotEqual(first.digest, second.digest)

    def test_only_completed_sha256_uploads_supply_a_digest(self) -> None:
        digest = "a" * 64
        asset = {"state": "uploaded", "digest": "sha256:" + digest}
        self.assertEqual(uploaded_digest(asset), digest)
        for invalid in (None, digest, "sha512:" + digest):
            with self.subTest(invalid=invalid):
                self.assertEqual(uploaded_digest({**asset, "digest": invalid}), "")
        self.assertEqual(uploaded_digest({**asset, "state": "new"}), "")

    def setUp(self) -> None:
        self.api = FakeReleases([release(index) for index in range(8)])

    def test_verified_snapshot_does_not_write(self) -> None:
        legacy = release(6, legacy=True)
        self.api.items[6] = legacy
        self.api.manifests[legacy.identity] = checksum_content(legacy)
        reader = Mock(spec_set=ReleaseReader, wraps=self.api)
        self.assertEqual(find(reader, TAG), release(0))
        snapshot = verified_releases(reader, TAG)
        self.assertEqual(snapshot.tag, TAG)
        self.assertEqual(retention(snapshot.releases, TAG), [legacy, release(7)])
        self.assertEqual(self.api.changes, [])

    def test_moved_protected_week_blocks_all_removals(self) -> None:
        # A moved tag in the retained six must not displace a valid older week.
        protected = release(3)
        self.api.moved.add(protected.tag)
        with self.assertRaisesRegex(ValueError, protected.tag):
            run_cleanup(self.api, TAG, lambda _message: None)
        self.assertEqual(self.api.changes, [])

    def test_exact_ten_asset_release_remains_verifiable(self) -> None:
        legacy = release(6, legacy=True)
        self.assertEqual(len(legacy.assets), 11)
        self.assertTrue(complete(legacy))
        verify_complete(legacy, parse_manifest(checksum_content(legacy)))

        removed_msi = replace(
            legacy,
            assets=tuple(
                item
                for item in legacy.assets
                if not item[0].endswith("windows-aarch64.msi")
            ),
        )
        self.assertTrue(complete(removed_msi))
        with self.assertRaisesRegex(ValueError, "Invalid SHA256SUMS"):
            verify_complete(removed_msi, parse_manifest(checksum_content(legacy)))

        changed = dict(legacy.assets)
        arm_msi = next(name for name in changed if name.endswith("windows-aarch64.msi"))
        changed[arm_msi] = "0" * 64
        with self.assertRaisesRegex(ValueError, "SHA256SUMS differs"):
            verify_complete(
                replace(legacy, assets=tuple(changed.items())),
                parse_manifest(checksum_content(legacy)),
            )

    def test_duplicate_upload_blocks_cleanup_even_with_identical_digest(self) -> None:
        latest = self.api.items[0]
        repeated = latest.assets[0]
        duplicate = replace(latest, assets=(*latest.assets, repeated))
        self.api.items[0] = duplicate
        self.assertFalse(complete(duplicate))
        self.assertEqual(retention(self.api.releases(), TAG), [])
        with self.assertRaisesRegex(ValueError, "duplicate") as raised:
            verify_assets(duplicate, dict(latest.assets))
        self.assertIn(repeated[0], str(raised.exception))

    def test_valid_manifest_with_wrong_upload_digest_blocks_every_removal(self) -> None:
        latest = self.api.items[0]
        assets = dict(latest.assets)
        assets["SHA256SUMS"] = "0" * 64
        self.api.items[0] = replace(latest, assets=tuple(assets.items()))
        with self.assertRaisesRegex(ValueError, "SHA256SUMS asset digest mismatch"):
            verify_complete(
                self.api.items[0], self.api.checksum_manifest(latest.identity)
            )
        with self.assertRaisesRegex(ValueError, "SHA256SUMS asset digest mismatch"):
            run_cleanup(self.api, TAG, lambda _message: None)
        self.assertEqual(self.api.changes, [])
