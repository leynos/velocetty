"""Write weekly release decisions to stderr and an optional Actions summary."""

import sys
from pathlib import Path


def report(message: str, summary: Path | None) -> None:
    """Mirror one decision to the job log and summary file when present."""
    print(message, file=sys.stderr, flush=True)
    if summary:
        with summary.open("a", encoding="utf-8") as stream:
            print("    " + message, file=stream)
