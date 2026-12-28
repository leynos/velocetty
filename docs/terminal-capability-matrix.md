# Compare terminal cursor replies

Use the [Electron replay baseline](baud-to-the-bone-baseline.md) and a separate
checkout per runtime. The harness uses the application's real Bash PTY on
Linux. It pins the grid to 80 columns by 24 rows and disables later refits. It
reads device status reports (DSR) under raw mode. A fresh evidence directory
prevents a failed run from picking up stale JSON.

Install the locked Bun dependencies. Supply the absolute paths to the built
application entry and matching Electron binary. Set `EVIDENCE` to a new
subdirectory of an expiring scratch task. Select `5.3`, `5.5` or `6.0` to match
the build. For an unpacked binary set `ENTRY=packaged` and point `ELECTRON` at
the application executable.

```bash
uv venv target/width
uv pip install --python target/width/bin/python ucs-detect==2.3.13 wcwidth==0.9.6
xvfb-run -a bun test/replay/capabilities.ts "$EVIDENCE" "$ENTRY" "$ELECTRON" 5.3
```

The original synthetic probes in `test/replay/cursor.py` avoid redistributing
third-party animations or conformance suites. They use VT100 and VT220
operations for margins, wrap, graphic character selection, insertion and
erasure. They are a subset of the behaviours exercised by vttest and esctest2.
They do not reproduce Kermit's artwork. Each checkpoint requests a live cursor
reply after writing a small independent sequence unpaced, at 120 bytes per
second and at 960 bytes per second. The harness saves all replies in
`cursor.json` before comparing them with the pinned expectations.

The pinned alternative to Kermit's `torture.vt` is the original eight-frame
arrow sequence in `test/replay/vt-frames.ts`. It avoids redistributing artwork
with unclear licensing. At each rate the driver feeds the same bytes directly
to the parser in batches of up to one sixtieth of a second. It compares the
contents of all visible rows after every write callback that ends a frame. The
checkpoints cover insertion, DEC graphics, erase, relative origin, scrolling
within margins, line wrap and a double-width request. The harness saves
`frames.json` before checking the result.

## Linux results

The application selects Unicode 11. These are one-based row and column pairs.
All three packaged builds used Electron 45.2.1 under Xvfb. The 5.3 baseline
uses the #318 runtime dependencies packaged by #405. The scoped builds come
from #319 and #321. All three rates agreed within each revision. The driver
recorded the renderer and active Unicode version in `runtime.json`.

| Capability                                | 5.3    | 5.5    | 6.0   |
| ----------------------------------------- | ------ | ------ | ----- |
| Renderer with WebGL disabled              | Canvas | Canvas | DOM   |
| Intermediate cell checks across all rates | 24/24  | 24/24  | 24/24 |
| DECRQCRA reply within one second          | None   | None   | None  |
| Double-width line wraps after 40 columns  | No     | No     | No    |
| Narrow width differences against wcwidth  | 5/12   | 0/12   | 0/12  |
| Joined emoji width differences            | 10/12  | 10/12  | 10/12 |
| Regional indicator width differences      | 0/12   | 0/12   | 0/12  |
| VS15 width differences                    | 12/12  | 12/12  | 12/12 |
| VS16 width differences                    | 23/24  | 23/24  | 23/24 |

The raw PTY requests a one-cell rectangular checksum independently of the
cursor tests. A null reply in `checksum.json` means that no response arrived
within one second. The driver checks the cells even when the request times out.

## Cursor checkpoints

| Checkpoint                                            | 5.3   | 5.5 and 6.0 |
| ----------------------------------------------------- | ----- | ----------- |
| Combining acute, heart with either variation selector | 1, 2  | 1, 2        |
| Joined woman technologist                             | 1, 5  | 1, 5        |
| British flag or wide ideograph                        | 1, 3  | 1, 3        |
| U+0600 after A                                        | 1, 2  | 1, 2        |
| U+0600 after A and cyan SGR                           | 1, 2  | 1, 3        |
| 81 ASCII cells                                        | 2, 2  | 2, 2        |
| Relative origin inside margins                        | 4, 4  | 4, 4        |
| Insert or erase after four cells                      | 1, 5  | 1, 5        |
| Two graphic or double-width characters                | 1, 3  | 1, 3        |
| Smooth scroll request at bottom                       | 24, 1 | 24, 1       |

The double-width request still advances by two ordinary columns for two
characters. A final cursor report cannot establish smooth animation or glyph
appearance. The styled difference has a short replay in a raw PTY.

```bash
printf 'A\033[36m\330\200\033[0m\033[6n'
```

The separate `widths.json` records a bounded ucs-detect sample against wcwidth.
U+0600 through U+0604 differed from the reference in 5.3 and agreed in 5.5. All
three builds retained differences for emoji variation selectors and joined
emoji. These results characterize compatibility. They do not imply full support
for the reference Unicode version. The #321 cursor reports were byte-for-byte
identical to 5.5 at all three rates.

## Manual checks and new deviations

Inspect the line drawing glyphs and double-size text on a real display. Compare
smooth scrolling enabled and disabled while scrolling through the same region.
The automated check establishes the final rows only. Glyph appearance, double
height and animation smoothness remain unqualified.

For a new difference save the failing JSON and the runtime details. Reduce the
input to the first differing checkpoint and the shortest preceding sequence
that reproduces it. Attach those bytes, rate, expected cells and observed cells
before changing a revision expectation.
