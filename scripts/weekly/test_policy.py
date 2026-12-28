"""Generate ordered and shuffled weekly evidence without accessing GitHub or files."""

import random
import unittest
from dataclasses import replace
from datetime import date, timedelta
from hashlib import sha256
from itertools import combinations

from policy import (
    ARCHES,
    FORMATS,
    Package,
    ReleaseRecord,
    expected_packages,
    manifest,
    names,
    retention,
    week,
)

TAG = "weekly-2026-12-21"
SHA = "a" * 40
HASH = "a" * 64


def release(index: int) -> ReleaseRecord:
    """Index zero is the most recent complete release."""
    day = date(2026, 12, 21) - timedelta(weeks=index)
    tag = f"weekly-{day}"
    packages = tuple(
        (name, "sha256:" + HASH) for name in sorted(expected_packages(tag))
    )
    sums = "".join(f"{HASH}  {name}\n" for name, _ in packages)
    assets = tuple(
        sorted(
            (*packages, ("SHA256SUMS", "sha256:" + sha256(sums.encode()).hexdigest()))
        )
    )
    return ReleaseRecord(index, tag, SHA, False, True, True, True, assets)


def matrix():
    return [
        Package(name, system, arch, SHA, HASH, True)
        for system in FORMATS
        for arch in ARCHES
        for name in sorted(names(TAG, system, arch))
    ]


class Policy(unittest.TestCase):
    def test_matrix(self):
        packages = matrix()
        first, *rest = packages
        hashes = {item.name: HASH for item in packages}
        self.assertEqual(len(manifest(packages, hashes, TAG, SHA).splitlines()), 10)
        for invalid in (
            rest,
            packages + [first],
            [replace(first, arch="aarch64"), *rest],
            [replace(first, commit="b" * 40), *rest],
            [replace(first, smoke=False), *rest],
        ):
            with self.assertRaisesRegex(ValueError, first.name):
                manifest(invalid, hashes, TAG, SHA)
        hashes[first.name] = "b" * 64
        with self.assertRaisesRegex(ValueError, first.name):
            manifest(packages, hashes, TAG, SHA)

    def test_every_proper_subset_is_rejected(self):
        packages = matrix()
        hashes = {item.name: HASH for item in packages}
        for size in range(len(packages)):
            for subset in combinations(packages, size):
                with self.assertRaises(ValueError):
                    manifest(list(subset), hashes, TAG, SHA)

    def test_every_duplicate_and_field_mutation_is_rejected(self):
        packages = matrix()
        hashes = {item.name: HASH for item in packages}
        for item in packages:
            others = [p for p in packages if p != item]
            for change in (
                {"name": "other"},
                {"platform": "other"},
                {"arch": "other"},
                {"commit": "b" * 40},
                {"checksum": "c" * 64},
                {"smoke": False},
            ):
                with self.assertRaises(ValueError):
                    manifest([*others, replace(item, **change)], hashes, TAG, SHA)
            with self.assertRaisesRegex(ValueError, item.name):
                manifest([*packages, item], hashes, TAG, SHA)

    def test_missing_file_with_null_receipt_hash_is_rejected(self):
        first, *rest = matrix()
        hashes = {item.name: HASH for item in rest}
        with self.assertRaisesRegex(ValueError, first.name):
            manifest([replace(first, checksum=None), *rest], hashes, TAG, SHA)

    def test_week_requires_exact_monday(self):
        for index in range(730):
            day = date(2024, 1, 1) + timedelta(days=index)
            tag = f"weekly-{day}"
            if day.weekday() == 0:
                self.assertEqual(week(tag), day)
            else:
                with self.assertRaises(ValueError):
                    week(tag)
            for wrong in (tag + "-manual", tag + "\n", tag[1:]):
                with self.assertRaises(ValueError):
                    week(wrong)

    def shuffled_pages(self, items, rng):
        order = items.copy()
        rng.shuffle(order)
        pages = []
        while order:
            cut = rng.randint(1, len(order))
            pages.append(order[:cut])
            order = order[cut:]
        return pages

    def test_retention(self):
        rng = random.Random(339)
        for size in (0, 5, 6, 7, 9, *range(32)):
            items = [release(index) for index in range(size)]
            protected = [
                replace(release(40 + i), **change)
                for i, change in enumerate(
                    (
                        {"draft": True},
                        {"prerelease": False},
                        {"marked": False},
                        {"automation": False},
                        {"tag": TAG + "-manual"},
                        {"assets": ()},
                    )
                )
            ]
            for _ in range(12):
                pages = self.shuffled_pages(items + protected, rng)
                self.assertEqual(retention(pages, TAG), items[6:])
                self.assertEqual(retention(pages, None), [])
                self.assertEqual(retention(pages, release(1).tag), [])
            if size > 6:
                survivors = items[:6] + items[7:]
                self.assertEqual(retention([survivors, survivors], TAG), survivors[6:])

    def test_incomplete_week_does_not_displace_a_complete_one(self):
        items = [release(i) for i in range(7)]
        items[2] = replace(items[2], assets=())
        self.assertEqual(retention([items], TAG), [])

    def test_incomplete_newer_week_blocks_cleanup_from_older_retry(self):
        items = [release(i) for i in range(8)]
        items[0] = replace(items[0], assets=())
        self.assertEqual(retention([items], items[1].tag), [])
