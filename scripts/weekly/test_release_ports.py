"""Exercise the weekly commands without a checkout, subprocess or network."""

import subprocess
import sys
import unittest
from dataclasses import replace
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import Mock

from artifacts import digest
from publish import PublicationContext, check_tag_if_present, publish
from release_api import Github
from release_fixtures import BUILD, checksum_content
from release_payload import release_record
from release_ports import ReleaseApi, ReleasePayloadError, ReleaseTransportError, Upload
from test_policy import SHA, TAG, release


class ReleasePorts(unittest.TestCase):
    def test_invalid_listing_or_row_raises_payload_error(self) -> None:
        for response in ("{", "{}", "[{}]", "[[{}]]", "[[null]]"):
            with (
                self.subTest(response=response),
                self.assertRaises(ReleasePayloadError),
            ):
                Github(Mock(return_value=response)).releases()
        with self.assertRaises(ReleasePayloadError):
            release_record({"assets": None})

    def test_successful_tag_verification_is_silent(self) -> None:
        api = Mock(spec=ReleaseApi)
        api.tag_exists.return_value = True
        api.target.return_value = SHA
        notify = Mock()
        check_tag_if_present(api, release(0), PublicationContext(BUILD, notify))
        api.target.assert_called_once_with(TAG)
        notify.assert_not_called()

    def test_existing_verified_publication_has_no_write_or_notification(self) -> None:
        final = release(0)
        api = Mock(spec=ReleaseApi)
        api.releases.return_value = [final]
        api.target.return_value = SHA
        notify = Mock()
        upload = Upload((), checksum_content(final).encode(), dict(final.assets))

        publish(api, upload, TAG, PublicationContext(BUILD, notify))

        api.target.assert_called_with(TAG)
        api.create_draft.assert_not_called()
        api.upload.assert_not_called()
        api.publish.assert_not_called()
        api.restore_draft.assert_not_called()
        api.delete.assert_not_called()
        notify.assert_not_called()

    def test_command_transitions_and_original_manifest_reach_ports_in_order(
        self,
    ) -> None:
        final = release(0)
        draft = replace(final, published=False)
        api = Mock(spec=ReleaseApi)
        api.tag_exists.return_value = False
        api.target.return_value = SHA
        api.releases.side_effect = [[], [draft], [draft], [final]]
        events: list[str] = []
        upload = Upload((), checksum_content(final).encode(), dict(final.assets))
        publish(api, upload, TAG, PublicationContext(BUILD, events.append))
        api.upload.assert_called_once_with(TAG, upload)
        api.publish.assert_called_once_with(TAG)
        self.assertEqual(
            events,
            [
                f"{TAG}: {state}; release {final.identity}; commit {SHA}"
                for state in ("draft created", "upload verified", "release published")
            ],
        )

    def test_adapter_stages_exact_bytes_only_for_the_upload(self) -> None:
        root = Path(self.enterContext(TemporaryDirectory()))
        package = root / "linux" / "package.zip"
        package.parent.mkdir()
        package.write_bytes(b"synthetic")
        manifest = b"test bytes\n"
        staged: list[Path] = []

        def run(*args: str) -> str:
            self.assertEqual(args[:4], ("release", "upload", TAG, str(package)))
            path = Path(args[4])
            self.assertEqual(path.name, "SHA256SUMS")
            self.assertEqual(path.read_bytes(), manifest)
            staged.append(path)
            return ""

        upload = Upload((package.name,), manifest, {package.name: digest(package)})
        api = Github(run, root=root)
        api.upload(TAG, upload)
        package.write_bytes(b"changed")
        with self.assertRaisesRegex(ValueError, "Package changed"):
            api.upload(TAG, upload)
        self.assertEqual(len(staged), 1)
        self.assertFalse(staged[0].exists())

    def test_transport_errors_have_a_domain_boundary(self) -> None:
        for error in [OSError("cannot start"), subprocess.CalledProcessError(1, "gh")]:
            with self.subTest(error=error):
                api = Github(Mock(side_effect=error))
                with self.assertRaises(ReleaseTransportError) as raised:
                    api.releases()
                self.assertIs(raised.exception.__cause__, error)

    def test_domain_imports_do_not_load_adapters(self) -> None:
        command = """
import sys
import release_ports, policy, release_records, weekly_targets, publication_events

forbidden = {"artifacts", "release_api", "subprocess", "reporting"}
loaded = sorted(forbidden.intersection(sys.modules))
if loaded:
    raise SystemExit(f"Unexpected adapter imports: {loaded}")
"""
        subprocess.run(
            [sys.executable, "-S", "-c", command],
            cwd=Path(__file__).parent,
            check=True,
        )
