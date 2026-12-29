"""Exercise the weekly commands without a checkout, subprocess or network."""

import unittest
from dataclasses import replace
from pathlib import Path
from unittest.mock import Mock

from artifacts import Upload
from publish import PublicationContext, check_tag_if_present, publish
from release_api import Github, release_record
from release_fixtures import BUILD, checksum_content
from release_ports import ReleaseApi, ReleasePayloadError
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
        manifest = b"test bytes\n"
        staged: list[Path] = []

        def run(*args: str) -> str:
            self.assertEqual(args[:4], ("release", "upload", TAG, "package.zip"))
            path = Path(args[4])
            self.assertEqual(path.name, "SHA256SUMS")
            self.assertEqual(path.read_bytes(), manifest)
            staged.append(path)
            return ""

        Github(run).upload(TAG, Upload((Path("package.zip"),), manifest, {}))
        self.assertFalse(staged[0].exists())
