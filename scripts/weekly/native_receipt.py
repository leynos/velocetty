"""Persist the completed weekly qualification receipt for one native target."""

import json
from dataclasses import asdict
from pathlib import Path

from native_types import NativeContext
from policy import Package


def write_receipt(receipts: tuple[Package, ...], context: NativeContext) -> Path:
    """Persist smoke evidence only after all packages passed qualification."""
    destination = context.paths.weekly / f"{context.system}-{context.arch}.json"
    destination.write_text(
        json.dumps([asdict(item) for item in receipts]), encoding="utf-8"
    )
    return destination
