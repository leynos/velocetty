"""Persist the completed weekly qualification receipt for one native target."""

import json
from dataclasses import asdict
from pathlib import Path

from native_types import NativeContext
from policy import Package


def write_receipt(receipts: tuple[Package, ...], context: NativeContext) -> Path:
    """Write the completed package smoke results for a native target.

    Parameters
    ----------
    receipts : tuple[Package, ...]
        Package identities and successful smoke outcomes to record.
    context : NativeContext
        Target identity and weekly output directory.

    Returns
    -------
    Path
        Path to the JSON receipt in the weekly output directory.

    Raises
    ------
    OSError
        If the receipt cannot be written.
    TypeError
        If a receipt contains a value that cannot be serialized as JSON.

    Examples
    --------
    ``write_receipt(receipts, context)`` returns the target's JSON receipt path.

    """
    destination = context.paths.weekly / f"{context.system}-{context.arch}.json"
    destination.write_text(
        json.dumps([asdict(item) for item in receipts]), encoding="utf-8"
    )
    return destination
