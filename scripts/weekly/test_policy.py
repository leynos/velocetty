"""Exercise publication admission and retention without a GitHub token."""

import unittest
from dataclasses import replace
from datetime import date, timedelta
from pathlib import Path
from tempfile import TemporaryDirectory

from policy import ARCHES, FORMATS, MARKER, Package, digest, manifest, names, retention

TAG = "weekly-2026-12-21"
SHA = "a" * 40


def release(index: int) -> dict:
    """Model the scheduled week index, with zero identifying the newest release."""
    day = date(2026, 12, 21) - timedelta(weeks=index)
    return {
        "tag_name": f"weekly-{day}",
        "prerelease": True,
        "draft": False,
        "body": MARKER + "\n",
        "author": {"login": "github-actions[bot]"},
    }


class Policy(unittest.TestCase):
    def test_matrix(self):
        with TemporaryDirectory() as folder:
            root = Path(folder)
            packages = []
            for platform in FORMATS:
                for arch in ARCHES:
                    for name in sorted(names(TAG, platform, arch)):
                        path = root / name
                        path.write_bytes(name.encode())
                        packages.append(
                            Package(name, platform, arch, SHA, digest(path), True)
                        )
            self.assertEqual(len(manifest(root, packages, TAG, SHA).splitlines()), 10)
            first, *rest = packages
            for invalid in (
                rest,
                packages + [first],
                [replace(first, arch="aarch64"), *rest],
                [replace(first, commit="b" * 40), *rest],
                [replace(first, smoke=False), *rest],
            ):
                with self.assertRaises(ValueError):
                    manifest(root, invalid, TAG, SHA)
            (root / first.name).write_bytes(b"corrupt")
            with self.assertRaises(ValueError):
                manifest(root, packages, TAG, SHA)

    def test_retention(self):
        protected = [
            {**release(8), **change}
            for change in (
                {"draft": True},
                {"prerelease": False},
                {"body": ""},
                {"author": {"login": "person"}},
                {"tag_name": TAG + "-manual"},
            )
        ]
        for size in (0, 5, 6, 7, 9):
            items = [release(index) for index in range(size)]
            pages = [items[::2], protected, items[1::2][::-1]]
            self.assertEqual(retention(pages, TAG), items[6:])
            self.assertEqual(retention(pages, None), [])
            self.assertEqual(retention(pages, release(1)["tag_name"]), [])
            if size > 6:
                survivors = [item for item in items if item != items[6]]
                self.assertEqual(retention([survivors, survivors], TAG), survivors[6:])
