"""Exercise the different tag requirements before and after weekly publication."""

import json
import unittest
from dataclasses import replace
from pathlib import Path
from subprocess import CalledProcessError, TimeoutExpired
from tempfile import TemporaryDirectory
from typing import Never
from unittest.mock import Mock, patch

import publish
from artifacts import upload_set
from publish import MovedTagError, check_tag_if_present
from release_api import Github
from release_fixtures import BUILD, CONTEXT, FakeReleases, downloads
from release_ports import (
    MARKER,
    MissingTagError,
    ReleaseReader,
    TagLookupUnavailable,
)
from test_policy import SHA, TAG, release


class PublicationTags(unittest.TestCase):
    def test_missing_draft_tag_skips_lookup(self) -> None:
        api = Mock(spec=ReleaseReader)
        api.tag_exists.return_value = False
        check_tag_if_present(api, release(0), CONTEXT)
        api.tag_exists.assert_called_once_with(TAG)
        api.target.assert_not_called()

    def test_existing_draft_tag_must_match_build(self) -> None:
        api = Mock(spec=ReleaseReader)
        api.tag_exists.return_value = True
        api.target.return_value = SHA
        check_tag_if_present(api, release(0), CONTEXT)
        api.target.assert_called_once_with(TAG)
        api.target.return_value = "b" * 40
        with self.assertRaisesRegex(MovedTagError, TAG):
            check_tag_if_present(api, release(0), CONTEXT)

    def test_existing_tag_blocks_create(self) -> None:
        run = Mock(
            return_value=json.dumps(
                [{"ref": f"refs/tags/{TAG}", "object": {"sha": SHA}}]
            )
        )
        with self.assertRaisesRegex(ValueError, TAG):
            publish.create_draft(Github(run), TAG, BUILD)
        self.assertIn("matching-refs", run.call_args.args[1])
        self.assertTrue(all(call.args[0] == "api" for call in run.call_args_list))

    def test_missing_tag_creates_only_a_prerelease_draft(self) -> None:
        run = Mock(return_value="[]")
        publish.create_draft(Github(run), TAG, BUILD)
        writes = [call.args for call in run.call_args_list if call.args[0] == "release"]
        (creation,) = writes
        self.assertEqual(creation[1:3], ("create", TAG))
        self.assertTrue(
            {"--draft", "--prerelease", "--latest=false", SHA} <= set(creation)
        )
        notes = creation[creation.index("--notes") + 1]
        self.assertTrue(notes.startswith(MARKER + "\n"))
        self.assertIn("/actions/runs/123", notes)

    def test_exact_target_ignores_longer_tag_names(self) -> None:
        other = {"ref": f"refs/tags/{TAG}-backup", "object": {"sha": "b" * 40}}
        exact = {"ref": f"refs/tags/{TAG}", "object": {"sha": SHA}}
        run = Mock(return_value=json.dumps([other]))
        api = Github(run)
        self.assertFalse(api.tag_exists(TAG))
        with self.assertRaises(MissingTagError):
            api.target(TAG)
        run.return_value = json.dumps([other, exact])
        self.assertEqual(api.target(TAG), SHA)
        self.assertTrue(api.tag_exists(TAG))

    def test_unusable_listing_never_proves_absence(self) -> None:
        ref = {"ref": f"refs/tags/{TAG}", "object": {"sha": SHA}}
        for raw in (
            "",
            "null",
            "{}",
            "[{}]",
            json.dumps([ref, ref]),
            json.dumps([ref]).replace(SHA, ""),
        ):
            with self.subTest(raw=raw), self.assertRaises(TagLookupUnavailable):
                Github(Mock(return_value=raw)).tag_exists(TAG)


class PublicationRecovery(unittest.TestCase):
    def setUp(self) -> None:
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        downloads(self.root)
        self.api = FakeReleases([])
        self.lines = []
        self.context = publish.PublicationContext(BUILD, self.lines.append)

    def publish(self) -> None:
        publish.publish(self.api, upload_set(self.root, TAG, SHA), TAG, self.context)

    def check_recovery(
        self, run: Mock, expected: type[Exception], message: str
    ) -> None:
        self.enterContext(patch.object(self.api, "target", Github(run).target))
        with self.assertRaises(expected):
            self.publish()
        run.assert_called_once_with(
            "api", "repos/{owner}/{repo}/git/matching-refs/tags/" + TAG
        )
        self.assertEqual(
            self.api.changes,
            [
                ("draft", TAG),
                ("upload", TAG),
                ("publish", TAG),
                ("restore-draft", self.api.items[0].identity),
            ],
        )
        self.assertFalse(self.api.items[0].published)
        self.assertIn(message, self.lines[-2])
        self.assertIn("draft restored", self.lines[-1])
        self.assertNotIn("moved tag", "\n".join(self.lines))

    def publish_with_changed_digest(self) -> None:
        publish_release = self.api.publish

        def publish_changed(tag: str) -> None:
            publish_release(tag)
            release = self.api.items[0]
            (name, _), *rest = release.assets
            self.api.items[0] = replace(release, assets=((name, "0" * 64), *rest))

        with patch.object(self.api, "publish", publish_changed):
            self.publish()

    def test_changed_digest_at_publication_restores_the_same_release(self) -> None:
        with self.assertRaisesRegex(ValueError, "Remote assets differ"):
            self.publish_with_changed_digest()
        release = self.api.items[0]
        self.assertFalse(release.published)
        self.assertEqual(self.api.changes[-1], ("restore-draft", release.identity))
        self.assertIn("draft restored", self.lines[-1])

    def test_second_change_during_digest_recovery_prevents_a_write(self) -> None:
        read = self.api.releases

        def mutate_after_snapshot():
            snapshot = list(read())
            if snapshot and snapshot[0].published:
                self.api.items[0] = replace(snapshot[0], assets=())
            return snapshot

        with (
            patch.object(self.api, "releases", mutate_after_snapshot),
            self.assertRaisesRegex(ValueError, "Cannot safely restore changed assets"),
        ):
            self.publish_with_changed_digest()
        self.assertTrue(self.api.items[0].published)
        self.assertEqual(self.api.changes[-1], ("publish", TAG))

    def test_mismatched_public_retry_is_read_only(self) -> None:
        self.publish()
        self.api.items[0] = replace(self.api.items[0], assets=())
        self.api.changes.clear()
        with self.assertRaisesRegex(ValueError, "Remote assets differ"):
            self.publish()
        self.assertTrue(self.api.items[0].published)
        self.assertEqual(self.api.changes, [])

    def test_missing_tag_returns_new_publication_to_draft(self) -> None:
        self.check_recovery(Mock(return_value="[]"), MissingTagError, "missing tag")

    def test_unavailable_lookup_returns_new_publication_to_draft(self) -> None:
        self.check_recovery(
            Mock(side_effect=TimeoutExpired("gh", 1200)),
            TagLookupUnavailable,
            "tag lookup unavailable",
        )

    def test_published_retry_never_writes_on_tag_failure(self) -> None:
        self.publish()
        self.api.changes.clear()
        for run, failure in (
            (Mock(return_value="[]"), MissingTagError),
            (Mock(side_effect=CalledProcessError(1, "gh")), TagLookupUnavailable),
        ):
            self.enterContext(patch.object(self.api, "target", Github(run).target))
            with self.subTest(failure=failure), self.assertRaises(failure):
                self.publish()
            self.assertTrue(self.api.items[0].published)
            self.assertEqual(self.api.changes, [])

    def test_replaced_release_during_lookup_is_never_edited(self) -> None:
        def replace_and_fail(*_args: str) -> Never:
            self.api.items[0] = replace(self.api.items[0], identity=900)
            raise CalledProcessError(1, "gh")

        self.enterContext(
            patch.object(self.api, "target", Github(replace_and_fail).target)
        )
        with self.assertRaisesRegex(
            ValueError, "Cannot safely restore changed release"
        ):
            self.publish()
        self.assertEqual(len(self.api.changes), 3)
        self.assertTrue(self.api.items[0].published)
        self.assertIn("tag lookup unavailable", self.lines[-1])

    def test_changed_assets_during_lookup_prevent_recovery(self) -> None:
        def change_assets(*_args: str) -> str:
            self.api.items[0] = replace(self.api.items[0], assets=())
            return "[]"

        self.enterContext(
            patch.object(self.api, "target", Github(change_assets).target)
        )
        with self.assertRaisesRegex(ValueError, "Cannot safely restore changed assets"):
            self.publish()
        self.assertEqual(len(self.api.changes), 3)
        self.assertTrue(self.api.items[0].published)

    def test_read_outage_during_recovery_never_triggers_blind_write(self) -> None:
        def outage(*_args: str) -> Never:
            self.enterContext(
                patch.object(
                    self.api, "releases", Mock(side_effect=CalledProcessError(1, "gh"))
                )
            )
            raise CalledProcessError(1, "gh")

        self.enterContext(patch.object(self.api, "target", Github(outage).target))
        with self.assertRaises(CalledProcessError):
            self.publish()
        self.api.releases.assert_called_once_with()
        self.assertTrue(self.api.items[0].published)
        self.assertEqual(len(self.api.changes), 3)
        self.assertIn("tag lookup unavailable", self.lines[-1])

    def test_uncertain_draft_write_is_never_retried(self) -> None:
        self.enterContext(
            patch.object(self.api, "target", Github(Mock(return_value="[]")).target)
        )
        self.enterContext(
            patch.object(
                self.api, "restore_draft", Mock(side_effect=TimeoutExpired("gh", 1200))
            )
        )
        with self.assertRaises(TimeoutExpired):
            self.publish()
        self.api.restore_draft.assert_called_once_with(self.api.items[0].identity)
        self.assertIn("missing tag", self.lines[-1])
