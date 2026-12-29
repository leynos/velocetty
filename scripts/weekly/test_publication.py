"""Exercise draft admission, interrupted cleanup and evidence using a local release port."""

import json
import unittest
from contextlib import redirect_stderr
from dataclasses import asdict, replace
from io import StringIO
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import Mock

import publish
from artifacts import digest, upload_set
from policy import owned, verify_assets
from release_api import MARKER, Github, parse_manifest, release_record
from retention import run_cleanup as cleanup
from test_policy import SHA, TAG, matrix, release

BUILD = publish.Build("example/repo", "https://example.invalid", "123", SHA)
CONTEXT = publish.PublicationContext(BUILD)


def downloads(root: Path):
    """Use real receipt bytes and packages in temporary download directories."""
    for item in matrix():
        folder = root / f"{item.platform}-{item.arch}"
        folder.mkdir(parents=True, exist_ok=True)
        file = folder / item.name
        file.write_bytes(item.name.encode())
        record = replace(item, checksum=digest(file))
        receipt = folder / "receipt.json"
        items = json.loads(receipt.read_text()) if receipt.exists() else []
        receipt.write_text(json.dumps([*items, asdict(record)]))


def checksum_content(item) -> str:
    return "".join(
        f"{digest}  {name}\n" for name, digest in item.assets if name != "SHA256SUMS"
    )


class FakeReleases:
    """Record semantic mutations independently of the GitHub CLI argument format."""

    def __init__(self, items):
        self.items = items
        self.changes = []
        self.moved = set()
        self.interrupt = False
        self.manifests = {item.identity: checksum_content(item) for item in items}

    def releases(self):
        return [*self.items[::2], *self.items[1::2]]

    def checksum_manifest(self, identity):
        return parse_manifest(self.manifests[identity])

    def target(self, tag):
        return "b" * 40 if tag in self.moved else SHA

    def tag_exists(self, tag):
        return False

    def create_draft(self, tag, sha, notes):
        self.changes.append(("draft", tag))
        item = replace(release(0), published=False, assets=())
        self.items.append(item)
        self.manifests[item.identity] = ""

    def upload(self, tag, files):
        self.changes.append(("upload", tag))
        assets = tuple(sorted((file.name, digest(file)) for file in files))
        self.items[0] = replace(self.items[0], assets=assets)
        self.manifests[self.items[0].identity] = next(
            file.read_text(encoding="utf-8")
            for file in files
            if file.name == "SHA256SUMS"
        )

    def publish(self, tag):
        self.changes.append(("publish", tag))
        self.items[0] = replace(self.items[0], published=True)

    def restore_draft(self, identity):
        self.changes.append(("restore-draft", identity))
        for index, item in enumerate(self.items):
            if item.identity == identity:
                self.items[index] = replace(item, published=False)
                return
        raise ValueError(f"Missing release identity: {identity}")

    def delete(self, tag):
        self.items = [item for item in self.items if item.tag != tag]
        self.changes.append(("remove", tag))
        if self.interrupt:
            self.interrupt = False
            raise TimeoutError


class Publication(unittest.TestCase):
    def test_create_upload_publish_and_read_only_retry(self):
        api = FakeReleases([])
        with TemporaryDirectory() as folder:
            root = Path(folder)
            downloads(root)
            publish.publish(api, root, TAG, CONTEXT)
            self.assertEqual(
                api.changes, [("draft", TAG), ("upload", TAG), ("publish", TAG)]
            )
            self.assertTrue(api.items[0].published)
            self.assertEqual(
                dict(api.items[0].assets), upload_set(root, TAG, SHA).expected
            )
            self.assertEqual(len(api.items[0].assets), 10)
            self.assertNotIn(
                f"Velocetty-{TAG}-windows-aarch64.msi",
                dict(api.items[0].assets),
            )
            api.changes.clear()
            publish.publish(api, root, TAG, CONTEXT)
            self.assertEqual(api.changes, [])

    def test_replaced_tag_blocks_draft_and_published_retry(self):
        with TemporaryDirectory() as folder:
            root = Path(folder)
            downloads(root)
            api = FakeReleases([])
            publish.publish(api, root, TAG, CONTEXT)
            api.moved.add(TAG)
            api.changes.clear()
            with self.assertRaisesRegex(ValueError, "Moved weekly tag"):
                publish.publish(api, root, TAG, CONTEXT)
            self.assertEqual(api.changes, [])
            api.items[0] = replace(api.items[0], published=False)
            api.tag_exists = lambda tag: tag in api.moved
            with self.assertRaisesRegex(ValueError, "Moved weekly tag"):
                publish.publish(api, root, TAG, CONTEXT)
            self.assertEqual(api.changes, [])

    def test_tag_moved_during_publication_returns_only_that_release_to_draft(self):
        api = FakeReleases([])
        publish_original = api.publish

        def move_on_publish(tag):
            publish_original(tag)
            api.moved.add(tag)

        api.publish = move_on_publish
        with TemporaryDirectory() as folder:
            downloads(Path(folder))
            summary = Path(folder) / "summary"
            stderr = StringIO()
            with (
                redirect_stderr(stderr),
                self.assertRaisesRegex(ValueError, "Moved weekly tag"),
            ):
                publish.publish(
                    api,
                    Path(folder),
                    TAG,
                    publish.PublicationContext(
                        BUILD, lambda message: publish.report(message, summary)
                    ),
                )
            summary_lines = summary.read_text().splitlines()
        self.assertFalse(api.items[0].published)
        self.assertEqual(api.changes[3], ("restore-draft", api.items[0].identity))
        expected = [
            f"{api.items[0].tag}: {state.value}; release {api.items[0].identity}; "
            f"commit {api.items[0].commit}"
            for state in (
                publish.PublicationState.DRAFT_CREATED,
                publish.PublicationState.UPLOAD_VERIFIED,
                publish.PublicationState.RELEASE_PUBLISHED,
                publish.PublicationState.MOVED_TAG_REFUSED,
                publish.PublicationState.DRAFT_RESTORED,
            )
        ]
        self.assertEqual(stderr.getvalue().splitlines(), expected)
        self.assertEqual(summary_lines, [f"    {line}" for line in expected])

    def test_tag_move_does_not_restore_a_replacement_release(self):
        api = FakeReleases([])
        publish_original = api.publish

        def replace_on_publish(tag):
            publish_original(tag)
            api.moved.add(tag)
            api.items[0] = replace(api.items[0], identity=900)

        api.publish = replace_on_publish
        with TemporaryDirectory() as folder:
            downloads(Path(folder))
            with self.assertRaisesRegex(ValueError, "Release changed"):
                publish.publish(api, Path(folder), TAG, CONTEXT)
        self.assertTrue(api.items[0].published)
        self.assertEqual(
            [event for event, _ in api.changes], ["draft", "upload", "publish"]
        )

    def test_extra_files_or_links_prevent_remote_writes(self):
        api = FakeReleases([])
        with TemporaryDirectory() as folder:
            root = Path(folder)
            downloads(root)
            job = next(root.iterdir())
            extra = job / "extra.rpm"
            extra.write_text("extra")
            with self.assertRaisesRegex(ValueError, "extra.rpm"):
                publish.publish(api, root, TAG, CONTEXT)
            extra.unlink()
            extra.symlink_to(job / "receipt.json")
            with self.assertRaisesRegex(ValueError, "extra.rpm"):
                publish.publish(api, root, TAG, CONTEXT)
            self.assertEqual(api.changes, [])

    def test_find_and_draft_retries_do_not_mutate(self):
        draft = replace(release(0), published=False)
        api = FakeReleases([draft])
        self.assertEqual(publish.ensure_draft(api, TAG, CONTEXT), draft)
        for invalid in (
            [draft, draft],
            [replace(draft, commit="b" * 40)],
            [replace(draft, ownership=replace(draft.ownership, marker_present=False))],
        ):
            api.items = invalid
            with self.assertRaisesRegex(ValueError, TAG):
                publish.ensure_draft(api, TAG, CONTEXT)
        self.assertEqual(api.changes, [])

    def test_checksum_download_uses_the_release_and_asset_identities(self):
        content = "a" * 64 + "  package.rpm\n"
        run = Mock(
            side_effect=[
                json.dumps([{"id": 72, "name": "SHA256SUMS", "state": "uploaded"}]),
                content,
            ]
        )
        self.assertEqual(Github(run).checksum_manifest(18), parse_manifest(content))
        base = "repos/{owner}/{repo}/releases"
        expected = [
            ("api", f"{base}/18/assets?per_page=100"),
            ("api", "-H", "Accept: application/octet-stream", f"{base}/assets/72"),
        ]
        self.assertEqual([call.args for call in run.call_args_list], expected)

    def test_draft_recovery_targets_the_exact_release_id(self):
        run = Mock(return_value="")
        Github(run).restore_draft(18)
        run.assert_called_once_with(
            "api",
            "--method",
            "PATCH",
            "repos/{owner}/{repo}/releases/18",
            "-F",
            "draft=true",
        )

    def test_bad_remote_digest_blocks_edit(self):
        api = FakeReleases([replace(release(0), published=False)])

        def corrupt(tag, files):
            FakeReleases.upload(api, tag, files)
            first, *rest = api.items[0].assets
            api.items[0] = replace(api.items[0], assets=((first[0], "bad"), *rest))

        api.upload = corrupt
        with TemporaryDirectory() as folder:
            root = Path(folder)
            downloads(root)
            with self.assertRaisesRegex(ValueError, "SHA256SUMS"):
                publish.publish(api, root, TAG, CONTEXT)
        self.assertEqual(api.changes, [("upload", TAG)])

    def test_asset_diagnostics_name_each_difference(self):
        record = replace(release(0), assets=(("extra", "x"), ("changed", "bad")))
        with self.assertRaisesRegex(ValueError, "extra.*missing-file.*changed"):
            verify_assets(record, {"missing-file": "x", "changed": "ok"})

    def test_github_translation_rejects_unfinished_assets(self):
        payload = {
            "id": 7,
            "tag_name": TAG,
            "target_commitish": SHA,
            "draft": False,
            "prerelease": True,
            "author": {"login": "github-actions[bot]"},
            "body": MARKER + "\nnotes",
            "assets": [{"name": "test", "state": "new", "digest": "untrusted"}],
        }
        self.assertEqual(
            release_record(payload),
            replace(release(0), identity=7, assets=(("test", ""),)),
        )
        for field, value in (
            ("author", None),
            ("body", "text" + MARKER + "\n"),
            ("prerelease", False),
        ):
            with self.subTest(field=field):
                self.assertFalse(owned(release_record({**payload, field: value})))

    def test_github_pagination_is_flattened_before_policy(self):
        def row(item):
            return {
                "id": item.identity,
                "tag_name": item.tag,
                "target_commitish": item.commit,
                "draft": not item.published,
                "prerelease": True,
                "author": {"login": "github-actions[bot]"},
                "body": MARKER + "\nnotes",
                "assets": [],
            }

        run = Mock(return_value=json.dumps([[row(release(0))], [row(release(1))]]))
        items = Github(run).releases()
        self.assertEqual([item.tag for item in items], [release(0).tag, release(1).tag])
        self.assertTrue(all(item.ownership.automated for item in items))
        self.assertEqual(len(items), 2)


class Retention(unittest.TestCase):
    def setUp(self):
        self.log = StringIO()
        self.enterContext(redirect_stderr(self.log))
        self.api = FakeReleases([release(i) for i in range(7)])

    def test_partial_publication_never_prunes(self):
        self.api.items[0] = replace(release(0), assets=())
        with self.assertRaisesRegex(ValueError, TAG):
            cleanup(self.api, TAG)
        self.assertEqual(self.api.changes, [])

    def test_changed_tag_cannot_be_removed(self):
        self.api.moved.add(release(6).tag)
        with self.assertRaisesRegex(ValueError, release(6).tag):
            cleanup(self.api, TAG)
        self.assertEqual(self.api.changes, [])

    def test_moved_latest_tag_cannot_trigger_retention(self):
        self.api.moved.add(TAG)
        with self.assertRaisesRegex(ValueError, TAG):
            cleanup(self.api, TAG)
        self.assertEqual(self.api.changes, [])

    def test_competing_retry_does_not_delete_replaced_release(self):
        first = self.api.releases()
        self.api.items[-1] = replace(release(6), identity=100)
        self.api.manifests[100] = self.api.manifests[release(6).identity]
        self.api.releases = Mock(side_effect=[first, self.api.releases()])
        with self.assertRaisesRegex(ValueError, "Candidate changed.*" + release(6).tag):
            cleanup(self.api, TAG)
        self.assertEqual(self.api.changes, [])

    def test_changed_package_digest_not_in_sums_blocks_retention(self):
        old = release(6)
        name = next(name for name, _ in old.assets if name != "SHA256SUMS")
        changed = tuple(
            (asset_name, "b" * 64 if asset_name == name else digest)
            for asset_name, digest in old.assets
        )
        self.api.items[-1] = replace(old, assets=changed)
        with self.assertRaisesRegex(
            ValueError, "SHA256SUMS differs from remote assets"
        ):
            cleanup(self.api, TAG)
        self.assertEqual(self.api.changes, [])

    def test_orphan_requires_recovery_from_the_verified_record(self):
        old = release(6)
        self.api.tag_exists = lambda tag: tag == old.tag
        with self.assertRaisesRegex(ValueError, "orphaned weekly tag"):
            cleanup(self.api, TAG)
        self.assertIn(
            f"{old.tag}: deleting release {old.identity} at {SHA}", self.log.getvalue()
        )
        cleanup(self.api, TAG)
        self.assertEqual(self.api.changes, [("remove", old.tag)])

    def test_cleanup_can_resume(self):
        interrupted = release(7)
        self.api.items.append(interrupted)
        self.api.manifests[interrupted.identity] = checksum_content(interrupted)
        self.api.interrupt = True
        with self.assertRaises(TimeoutError):
            cleanup(self.api, TAG)
        cleanup(self.api, TAG)
        cleanup(self.api, TAG)
        self.assertEqual(self.api.items, [release(i) for i in range(6)])
        self.assertEqual(self.api.changes, [("remove", release(i).tag) for i in (6, 7)])

    def test_summary_explains_all_decisions(self):
        self.api.items.append(replace(release(8), published=False))
        with TemporaryDirectory() as folder:
            summary = Path(folder) / "summary"
            cleanup(self.api, TAG, summary)
            for output in (summary.read_text(), self.log.getvalue()):
                self.assertIn(TAG + ": kept", output)
                self.assertIn(release(6).tag + ": removed", output)
                self.assertIn(release(8).tag + ": skipped", output)
