"""Exercise the GitHub release boundary with fixtures only."""

import unittest
from pathlib import Path
from unittest.mock import patch

import publish
from policy import expected_packages
from test_policy import SHA, TAG, release


def complete(index):
    """Make a release shaped like a verified weekly, including checksum metadata."""
    value = release(index)
    value["target_commitish"] = SHA
    value["assets"] = [
        {"name": name, "state": "uploaded", "digest": "sha256:" + "a" * 64}
        for name in expected_packages(value["tag_name"]) | {"SHA256SUMS"}
    ]
    return value


class Publication(unittest.TestCase):
    def test_partial_publication_never_prunes(self):
        releases = [complete(index) for index in range(7)]
        releases[0]["assets"].pop()
        with (
            patch.object(publish, "pages", return_value=[releases]),
            patch.object(publish, "gh") as gh,
        ):
            with self.assertRaises(ValueError):
                publish.cleanup(TAG)
            gh.assert_not_called()

    def test_changed_tag_cannot_be_removed(self):
        releases = [complete(index) for index in range(7)]
        with (
            patch.object(publish, "pages", return_value=[releases]),
            patch.object(publish, "gh", return_value="b" * 40) as gh,
        ):
            with self.assertRaises(ValueError):
                publish.cleanup(TAG)
            self.assertEqual(gh.call_count, 1)
            self.assertEqual(gh.call_args.args[0], "api")

    def test_cleanup_can_resume(self):
        releases = [complete(index) for index in range(8)]
        removed = []

        def fake(*args):
            if args[0] == "api":
                return SHA
            self.assertEqual(args[:2], ("release", "delete"))
            removed.append(args[2])
            releases.remove(
                next(entry for entry in releases if entry["tag_name"] == args[2])
            )
            if len(removed) == 1:
                raise TimeoutError
            return ""

        with (
            patch.object(publish, "pages", return_value=[releases]),
            patch.object(publish, "gh", side_effect=fake),
        ):
            with self.assertRaises(TimeoutError):
                publish.cleanup(TAG)
            publish.cleanup(TAG)
            publish.cleanup(TAG)
        self.assertEqual(releases, [complete(index) for index in range(6)])
        self.assertEqual(len(removed), 2)

    def test_bad_remote_digest_blocks_edit(self):
        draft = complete(0)
        draft["draft"] = True
        expected = {item["name"]: item["digest"] for item in draft["assets"]}
        draft["assets"][0]["digest"] = "sha256:" + "b" * 64
        with (
            patch.object(publish, "find", return_value=draft),
            patch.object(publish, "gh") as gh,
        ):
            with self.assertRaises(ValueError):
                publish.upload(Path("fixtures"), expected, TAG)
            self.assertEqual(gh.call_count, 1)
            self.assertEqual(gh.call_args.args[:2], ("release", "upload"))
