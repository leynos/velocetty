"""Generate ordered and shuffled weekly evidence without accessing GitHub or files."""

import random
import unittest
from dataclasses import replace
from datetime import date, timedelta
from hashlib import sha256
from itertools import chain, combinations

from native_architecture import ARCHITECTURE_ALIASES, canonical_architecture
from policy import (
    ARCHES,
    FORMATS,
    Package,
    ReleaseOwnership,
    WeeklyRelease,
    delivery,
    expected_packages,
    legacy_expected_packages,
    manifest,
    names,
    owned,
    package_suffix,
    previous_tag,
    retention,
    week,
)
from runner_facts import RunnerFacts, hosted_runner_policy, runner_facts

TAG = "weekly-2026-12-21"
SHA = "a" * 40
HASH = "a" * 64


def release(index: int, legacy: bool = False) -> WeeklyRelease:
    """Build a release fixture; index zero is latest and legacy selects ten assets.

    Parameters
    ----------
    index : int
        Number of weeks before the fixed fixture date.
    legacy : bool, default=False
        Whether to include the former Windows ARM64 MSI asset.

    Returns
    -------
    WeeklyRelease
        Published automated release with deterministic package digests.

    Raises
    ------
    OverflowError
        If the requested week is outside the supported date range.
    """
    day = date(2026, 12, 21) - timedelta(weeks=index)
    tag = f"weekly-{day}"
    package_names = legacy_expected_packages(tag) if legacy else expected_packages(tag)
    packages = tuple((name, HASH) for name in sorted(package_names))
    sums = "".join(f"{HASH}  {name}\n" for name, _ in packages)
    assets = tuple(
        sorted((*packages, ("SHA256SUMS", sha256(sums.encode()).hexdigest())))
    )
    return WeeklyRelease(
        index,
        tag,
        SHA,
        True,
        ReleaseOwnership(True, True, True),
        assets,
    )


def matrix() -> list[Package]:
    """Create the nine current native package receipts.

    Returns
    -------
    list[Package]
        One successful receipt per package in the current weekly matrix.
    """
    return [
        Package(name, system, arch, SHA, HASH, True)
        for system in FORMATS
        for arch in ARCHES
        for name in sorted(names(TAG, system, arch))
    ]


def hosted_environment(runner_os: str) -> dict[str, str]:
    """Build a representative hosted runner environment for one OS label.

    Parameters
    ----------
    runner_os : str
        GitHub Actions runner label, for example ``Linux`` or ``Windows``.

    Returns
    -------
    dict[str, str]
        Environment values accepted by the weekly runner-facts policy.
    """
    return {
        "GITHUB_ACTIONS": "true",
        "CI": "true",
        "GITHUB_RUN_ID": "1234",
        "GITHUB_WORKSPACE": "/runner/work/velocetty",
        "RUNNER_TEMP": "/runner/temp",
        "WEEKLY_INSTALL_TRIAL": "true",
        "WEEKLY_RUNNER_ENVIRONMENT": "github-hosted",
        "RUNNER_OS": runner_os,
    }


class Policy(unittest.TestCase):
    """Specification tests for weekly target, ownership and retention helpers."""

    def test_shared_runner_gate_rejects_the_same_environment_mutations(self) -> None:
        targets = (
            ("linux", "Linux", "Linux", 1000),
            ("windows", "Windows", "Windows", None),
            ("macos", "Darwin", "macOS", 501),
        )
        for system, host, runner_os, uid in targets:
            environment = hosted_environment(runner_os)
            with self.subTest(system=system):
                facts = RunnerFacts(True, True, runner_os, True, True, True, host, uid)
                self.assertEqual(runner_facts(environment, host, uid), facts)
                hosted_runner_policy(system, facts)
                for key in environment:
                    with self.subTest(key=key), self.assertRaises(ValueError):
                        hosted_runner_policy(
                            system, runner_facts({**environment, key: ""}, host, uid)
                        )
                with self.assertRaisesRegex(ValueError, "host operating system"):
                    hosted_runner_policy(system, replace(facts, host_system="local"))
        with self.assertRaisesRegex(ValueError, "ordinary user"):
            hosted_runner_policy(
                "linux", runner_facts(hosted_environment("Linux"), "Linux", 0)
            )

    def test_shared_delivery_suffix_and_previous_week_policies(self) -> None:
        self.assertEqual(delivery("windows", "aarch64"), "portable")
        self.assertEqual(delivery("windows", "x86_64"), "installer")
        self.assertEqual(package_suffix("windows", "aarch64"), ".zip")
        self.assertEqual(package_suffix("windows", "x86_64"), ".msi")
        self.assertEqual(package_suffix("linux", "aarch64"), ".rpm")
        self.assertEqual(package_suffix("macos", "x86_64"), ".pkg")
        self.assertEqual(previous_tag("weekly-2027-01-04"), "weekly-2026-12-28")

    def test_architecture_aliases_and_platform_labels_have_one_mapping(self) -> None:
        for arch, aliases in ARCHITECTURE_ALIASES.items():
            for alias in aliases:
                with self.subTest(alias=alias):
                    self.assertEqual(canonical_architecture(alias), arch)

    def test_each_ownership_fact_is_required(self) -> None:
        item = release(0)
        self.assertTrue(owned(item))
        for change in [
            {"automated": False},
            {"marker_present": False},
            {"prerelease": False},
        ]:
            with self.subTest(change=change):
                self.assertFalse(
                    owned(replace(item, ownership=replace(item.ownership, **change)))
                )

    def test_matrix(self) -> None:
        packages = matrix()
        first, *rest = packages
        hashes = {item.name: HASH for item in packages}
        self.assertEqual(len(manifest(packages, hashes, TAG, SHA)), 9)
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

    def test_current_matrix_keeps_arm64_zip_and_omits_deferred_msi(self) -> None:
        current = expected_packages(TAG)
        self.assertIn(f"Velocetty-{TAG}-windows-aarch64.zip", current)
        self.assertNotIn(f"Velocetty-{TAG}-windows-aarch64.msi", current)
        self.assertEqual(len(legacy_expected_packages(TAG)), 10)
        stale_msi = Package(
            f"Velocetty-{TAG}-windows-aarch64.msi",
            "windows",
            "aarch64",
            SHA,
            HASH,
            True,
        )
        packages = matrix()
        hashes = {item.name: HASH for item in packages}
        hashes[stale_msi.name] = HASH
        with self.assertRaisesRegex(ValueError, stale_msi.name):
            manifest([*packages, stale_msi], hashes, TAG, SHA)

    def test_every_proper_subset_is_rejected(self) -> None:
        packages = matrix()
        hashes = {item.name: HASH for item in packages}
        for size in range(len(packages)):
            for subset in combinations(packages, size):
                with self.assertRaises(ValueError):
                    manifest(list(subset), hashes, TAG, SHA)

    def test_every_duplicate_and_field_mutation_is_rejected(self) -> None:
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

    def test_missing_file_with_null_receipt_hash_is_rejected(self) -> None:
        first, *rest = matrix()
        hashes = {item.name: HASH for item in rest}
        with self.assertRaisesRegex(ValueError, first.name):
            manifest([replace(first, checksum=None), *rest], hashes, TAG, SHA)

    def test_week_requires_exact_monday(self) -> None:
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

    def shuffled_pages(
        self, items: list[WeeklyRelease], rng: random.Random
    ) -> list[list[WeeklyRelease]]:
        """Partition a shuffled release sequence into non-empty pages.

        Parameters
        ----------
        items : list[WeeklyRelease]
            Release snapshots to shuffle and partition.
        rng : random.Random
            Deterministic random generator used for ordering and page sizes.

        Returns
        -------
        list[list[WeeklyRelease]]
            Pages covering each input release exactly once.
        """
        order = items.copy()
        rng.shuffle(order)
        pages = []
        while order:
            cut = rng.randint(1, len(order))
            pages.append(order[:cut])
            order = order[cut:]
        return pages

    def test_retention(self) -> None:
        rng = random.Random(339)
        for size in (0, 5, 6, 7, 9, *range(32)):
            items = [release(index) for index in range(size)]
            protected = [
                replace(release(40 + i), **change)
                for i, change in enumerate(
                    (
                        {"published": False},
                        {"ownership": ReleaseOwnership(False, True, True)},
                        {"tag": TAG + "-manual"},
                        {"assets": ()},
                    )
                )
            ]
            for _ in range(12):
                pages = self.shuffled_pages(items + protected, rng)
                self.assertEqual(retention(chain.from_iterable(pages), TAG), items[6:])
                self.assertEqual(retention(chain.from_iterable(pages), None), [])
                self.assertEqual(
                    retention(chain.from_iterable(pages), release(1).tag), []
                )
            if size > 6:
                survivors = items[:6] + items[7:]
                self.assertEqual(
                    retention([*survivors, *survivors], TAG), survivors[6:]
                )

    def test_incomplete_week_does_not_displace_a_complete_one(self) -> None:
        items = [release(i) for i in range(7)]
        items[2] = replace(items[2], assets=())
        self.assertEqual(retention(items, TAG), [])

    def test_incomplete_newer_week_blocks_cleanup_from_older_retry(self) -> None:
        items = [release(i) for i in range(8)]
        items[0] = replace(items[0], assets=())
        self.assertEqual(retention(items, items[1].tag), [])
