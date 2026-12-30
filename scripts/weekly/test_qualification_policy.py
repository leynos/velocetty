"""Exercise the weekly release rules with typed observations and no files or JSON."""

import unittest
from dataclasses import replace

from qualification_policy import InstallerEvidence, PortableEvidence, validate_target

TAG = "weekly-2026-12-28"
DIGEST = "ab" * 32
INSTALLER = InstallerEvidence(
    platform="linux",
    arch="x86_64",
    delivery="installer",
    previous_tag="weekly-2026-12-21",
    upgraded_from="4.0.0~weekly.20261221",
    upgraded_to="4.0.0~weekly.20261228",
    version_order=((2026, 12, 21), (2026, 12, 28)),
    installed=True,
    removed=True,
    upgrade_succeeded=True,
    pty_smoke=True,
    signature_state="signed",
    disclosure="Verified the package signature.",
    installer_name="Velocetty-weekly-2026-12-28-linux-x86_64.rpm",
    installer_sha256=DIGEST,
)
PORTABLE = PortableEvidence(
    platform="windows",
    arch="aarch64",
    delivery="portable",
    previous_tag="weekly-2026-12-21",
    extracted=True,
    cleaned_up=True,
    launch_succeeded=True,
    pty_smoke=True,
    signature_state="unsigned",
    disclosure="Unsigned portable archive.",
    package_name="Velocetty-weekly-2026-12-28-windows-aarch64.zip",
    package_sha256=DIGEST,
)


class QualificationPolicy(unittest.TestCase):
    def test_complete_installer_and_portable_observations_qualify(self) -> None:
        for record in (INSTALLER, PORTABLE):
            validate_target(TAG, record, DIGEST)

    def test_each_lifecycle_observation_is_required(self) -> None:
        for record, fields in (
            (INSTALLER, ("installed", "removed", "upgrade_succeeded", "pty_smoke")),
            (PORTABLE, ("extracted", "cleaned_up", "launch_succeeded", "pty_smoke")),
        ):
            for field in fields:
                with (
                    self.subTest(target=record.platform, field=field),
                    self.assertRaisesRegex(ValueError, "Qualification failed"),
                ):
                    validate_target(TAG, replace(record, **{field: False}), DIGEST)

    def test_record_kind_and_architecture_must_agree_with_delivery(self) -> None:
        for record in (
            replace(PORTABLE, arch="x86_64"),
            replace(INSTALLER, delivery="portable", platform="windows", arch="aarch64"),
            replace(PORTABLE, delivery="installer", arch="x86_64"),
        ):
            with (
                self.subTest(record=record),
                self.assertRaisesRegex(ValueError, "Wrong delivery kind"),
            ):
                validate_target(TAG, record, DIGEST)

    def test_signature_and_previous_week_cannot_be_inferred_from_success(self) -> None:
        for record in (INSTALLER, PORTABLE):
            for observation in (
                replace(record, previous_tag="weekly-2026-12-14"),
                replace(record, signature_state="unknown"),
                replace(record, disclosure=" "),
            ):
                with self.subTest(record=observation), self.assertRaises(ValueError):
                    validate_target(TAG, observation, DIGEST)
        with self.assertRaisesRegex(ValueError, "upgraded_from"):
            validate_target(TAG, replace(INSTALLER, upgraded_from=" "), DIGEST)

    def test_installed_upgrade_requires_newer_version_and_changed_identity(
        self,
    ) -> None:
        for changes, expected in (
            ({"version_order": ((2026, 12, 28), (2026, 12, 21))}, "not newer"),
            ({"version_order": ((2026, 12, 21), (2026, 12, 21))}, "not newer"),
            ({"upgraded_to": INSTALLER.upgraded_from}, "identity did not change"),
        ):
            with (
                self.subTest(changes=changes),
                self.assertRaisesRegex(ValueError, expected),
            ):
                validate_target(TAG, replace(INSTALLER, **changes), DIGEST)

    def test_package_identity_and_bare_lowercase_digest_are_both_required(self) -> None:
        for record in (INSTALLER, PORTABLE):
            for digest in (None, "c" * 64):
                with (
                    self.subTest(digest=digest),
                    self.assertRaisesRegex(ValueError, "differs from upload"),
                ):
                    validate_target(TAG, record, digest)
        for digest in (DIGEST.upper(), DIGEST[:-1], "z" * 64):
            with (
                self.subTest(digest=digest),
                self.assertRaisesRegex(ValueError, "Invalid package SHA-256"),
            ):
                validate_target(TAG, replace(PORTABLE, package_sha256=digest), digest)
        with self.assertRaisesRegex(ValueError, "Wrong package for target"):
            validate_target(
                TAG, replace(INSTALLER, installer_name=PORTABLE.package_name), DIGEST
            )
