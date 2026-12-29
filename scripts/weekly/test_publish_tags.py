"""Exercise the different tag requirements before and after weekly publication."""

import unittest
from subprocess import CalledProcessError
from unittest.mock import Mock

from publish import MovedTagError, check_tag_if_present, require_tag_target
from release_api import ReleaseReader
from test_policy import SHA, TAG, release
from test_publication import CONTEXT


class PublicationTags(unittest.TestCase):
    def test_missing_draft_tag_skips_lookup(self):
        api = Mock(spec=ReleaseReader)
        api.tag_exists.return_value = False
        check_tag_if_present(api, release(0), CONTEXT)
        api.tag_exists.assert_called_once_with(TAG)
        api.target.assert_not_called()

    def test_existing_draft_tag_must_match_build(self):
        api = Mock(spec=ReleaseReader)
        api.tag_exists.return_value = True
        api.target.return_value = SHA
        check_tag_if_present(api, release(0), CONTEXT)
        api.target.assert_called_once_with(TAG)
        api.target.return_value = "b" * 40
        with self.assertRaisesRegex(MovedTagError, TAG):
            check_tag_if_present(api, release(0), CONTEXT)

    def test_missing_published_tag_propagates_lookup_failure(self):
        api = Mock(spec=ReleaseReader)
        api.target.side_effect = CalledProcessError(1, "gh")
        with self.assertRaises(CalledProcessError):
            require_tag_target(api, release(0), CONTEXT)
        api.target.assert_called_once_with(TAG)
        api.tag_exists.assert_not_called()
