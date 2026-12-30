"""Measure cursor positions at three output rates on an 80 by 24 PTY.

The measure script seeded by capability-files.ts runs this before ucs-detect.
Each ready file holds a screen for pty-screens.ts until the driver acknowledges
it. The driver retains cursor.json and checksum.json after the terminal resets.
"""

import json
import os
import time
import re
import select
import termios
import tty
from pathlib import Path


def measure(key: str, text: str, rate: int) -> list[int]:
    """Report the one-based cursor position after a reset and a test string."""
    frame = f"\033[0m\033[?6l\033[r\033[2J\033[H{text}\033[6n".encode()
    if rate:
        start = time.monotonic()
        for count, byte in enumerate(frame, start=1):
            os.write(1, bytes([byte]))
            time.sleep(max(0, start + count / rate - time.monotonic()))
    else:
        os.write(1, frame)
    position = read_position()
    await_screen(key, rate)
    return position


def await_screen(key: str, rate: int) -> None:
    """Hold the next reset until the driver acknowledges a screen such as 120-wrap."""
    Path(f"{rate}-{key}.ready").touch()
    deadline = time.monotonic() + 10
    while not Path(f"{rate}-{key}.ack").exists():
        if time.monotonic() >= deadline:
            raise TimeoutError(f"No screen acknowledgement for {key} at {rate}")
        time.sleep(0.01)


def read_position() -> list[int]:
    """Read one bounded reply such as row 1, column 2 from the PTY."""
    response = bytearray()
    while len(response) < 64 and select.select([0], [], [], 3)[0]:
        response.extend(os.read(0, 1))
        found = re.search(rb"\x1b\[(\d+);(\d+)R", response)
        if found:
            return [int(value) for value in found.groups()]
    raise ValueError("Missing cursor report")


def checksum_reply() -> str | None:
    """Request a one-cell DECRQCRA and report support independently of DSR."""
    os.write(1, b"\033[1;1;1;1;1;1*y")
    if not select.select([0], [], [], 1)[0]:
        return None
    return os.read(0, 128).decode("ascii")


cases = {
    "combining": "e\u0301",
    "zwj": "👩\u200d💻",
    "flag": "🇬🇧",
    "text": "♥\ufe0e",
    "emoji": "♥\ufe0f",
    "wide": "界",
    **{f"U+{cp:04X}": chr(cp) for cp in range(0x600, 0x605)},
    "prefixed": "A\u0600",
    "isolated": "A\033[36m\u0600\033[0m",
    "wrap": "X" * 81,
    "double-width": "\033#6AB",
    "smooth": "\033[?4h\033[24;1H\n",
    "origin": "\033[2;8r\033[?6h\033[3;4H",
    "erase": "abcd\033[2K",
    "insert": "abCD\033[3G\033[2@",
    "graphics": "\033(0qq\033(B",
}
saved = termios.tcgetattr(0)
try:
    tty.setraw(0)
    if os.get_terminal_size() != (80, 24):
        raise ValueError(f"Expected 80 columns and 24 rows, got {os.get_terminal_size()}")
    Path("checksum.json").write_text(json.dumps({"reply": checksum_reply()}))
    result = {
        str(rate): {key: measure(key, value, rate) for key, value in cases.items()}
        for rate in (0, 120, 960)
    }
    Path("cursor.json").write_text(json.dumps(result))
    if not result["0"] == result["120"] == result["960"]:
        raise ValueError("Pacing changed cursor reports")
finally:
    termios.tcsetattr(0, termios.TCSANOW, saved)
    os.write(1, b"\033c")
