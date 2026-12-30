"""Check the shared weekly status writer's stderr and summary outputs."""

import io
import unittest
from contextlib import redirect_stderr
from pathlib import Path
from tempfile import TemporaryDirectory

from reporting import report


class Reporting(unittest.TestCase):
    def test_report_mirrors_status_to_stderr_and_optional_summary(self) -> None:
        with TemporaryDirectory() as folder:
            summary = Path(folder) / "summary.md"
            summary.write_text("Earlier step\n", encoding="utf-8")
            output = io.StringIO()
            with redirect_stderr(output):
                report("weekly published", summary)
            self.assertEqual(output.getvalue(), "weekly published\n")
            self.assertEqual(
                summary.read_text(encoding="utf-8"),
                "Earlier step\n    weekly published\n",
            )

    def test_report_writes_stderr_when_summary_is_absent(self) -> None:
        output = io.StringIO()
        with redirect_stderr(output):
            report("weekly retained", None)
        self.assertEqual(output.getvalue(), "weekly retained\n")


if __name__ == "__main__":
    unittest.main()
