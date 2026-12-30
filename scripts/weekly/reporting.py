"""Write weekly release decisions to stderr and an optional Actions summary."""

import sys
from pathlib import Path


def report(message: str, summary: Path | None) -> None:
    """Write one decision to stderr and, when supplied, the job summary.

    Parameters
    ----------
    message : str
        Decision text to report.
    summary : Path or None
        Optional Actions summary file to append.
    Returns
    -------
    None
    Raises
    ------
    OSError
        The summary file cannot be opened or written.

    Notes
    -----
    Writes to stderr and appends an indented copy to ``summary``.
    Example: ``report("Published weekly", summary_path)``.
    """
    print(message, file=sys.stderr, flush=True)
    if summary:
        with summary.open("a", encoding="utf-8") as stream:
            print("    " + message, file=stream)
