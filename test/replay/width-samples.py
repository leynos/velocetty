"""Record each width comparison made by the pinned ucs-detect CLI.

The measure script in capability-files.ts supplies the sample output path
before the detector arguments. The trace records passing and failing inputs
for width-policy.ts alongside the detector's own aggregate report.
"""

import inspect
import json
import sys
from pathlib import Path

from ucs_detect import main, measure


def comparison_line() -> int:
    """Fail closed if the pinned library changes its measurement boundary."""
    source, first = inspect.getsourcelines(measure.test_support)
    matches = [
        first + index
        for index, line in enumerate(source)
        if line.strip().startswith("if (delta_ypos, delta_xpos) == (0, expected_width)")
    ]
    if len(matches) != 1:
        raise RuntimeError("Expected one width comparison in ucs-detect 2.3.13")
    return matches[0]


def record_samples(output: Path) -> int | None:
    """Run the original CLI and retain only the measured Unicode samples."""
    checkpoint = comparison_line()
    samples = []

    def record(frame, event, _arg):
        if event == "line" and frame.f_lineno == checkpoint:
            values = frame.f_locals
            samples.append([
                values["test_type"], values["wchars_str"], values["expected_width"],
                values["delta_xpos"], values["delta_ypos"],
            ])
        return record

    def trace(frame, _event, _arg):
        return record if frame.f_code is measure.test_support.__code__ else None

    previous = sys.gettrace()
    try:
        sys.settrace(trace)
        return main()
    finally:
        sys.settrace(previous)
        output.write_text(json.dumps(samples), encoding="utf-8")


if __name__ == "__main__":
    sys.exit(record_samples(Path(sys.argv.pop(1))))
