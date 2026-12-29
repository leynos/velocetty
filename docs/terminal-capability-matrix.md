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

The pinned alternative to Kermit's `torture.vt` is the original sixteen-frame
arrow sequence in `test/replay/vt-frames.ts`. It avoids redistributing artwork
with unclear licensing. At each rate the driver feeds the same bytes directly
to the parser in batches of up to one sixtieth of a second. It compares the
contents of all visible rows after every write callback that ends a frame. The
checkpoints cover insertion, DEC graphics, erase, relative origin, scrolling
within margins, line wrap, double width and both halves of double height. One
frame checks bold, italic, underline, inverse, strike and both RGB colours on
one cell. The buffer exposes text and attributes but no double-height row flag.
The harness saves `frames.json` before checking the result.

Frames 13 and 14 check the device control string boundary used in `torture.vt`.
The first writes `PRE`, opens the string with `ESC P`, sends `rEM1` and stops
after the first byte of the string terminator. Only `PRE` may be visible. The
next write completes the terminator with a backslash and adds `POST`. The row
must read `PREPOST`. This tests payload suppression and resumption across
writes. It does not test GIGI graphics or reproduce the original animation's
artwork, timings or full sequence order.

The comparison used [the Kermit variant][kermit] of 3,190 bytes with SHA-256
`3e602dfca3a9183c2d2b2d5010592e8e1449ccfb43325eff0ec040f2257f362d`. The
original file is not redistributed. Frame 15 checks three BEL events through
xterm's bell listener. It sends the VT100 load-LED (DECLL) controls for
indicators 1 through 4, the combined list and reset. The controls must leave
`LEFTRIGHT` contiguous, with no printed parameters. Frame 16 checks that text
and DEC line drawing resume after the mode controls and shift-in. These parser
checks cannot establish audible output, a visual bell, physical keyboard
indicator changes or keypad behaviour. Check those manually where supported. No
indicator state is exposed by the public terminal API.

[kermit]: https://maistrelis.com/ascii-art/vt100-animations/files/kermit/torture.vt

## Live screen checkpoints

After each reply the PTY waits up to ten seconds for the driver to read the
visible grid and acknowledge it. A timeout fails the run. In `screens.json`
each non-empty or wrapped row records its zero-based row number and wrap flag.
Each cell gives its zero-based column, text and width. Ordinary empty cells of
width one are implicit. A wide glyph's trailing cell has width zero.

The selected [vttest](https://invisible-island.net/vttest/) behaviours are
cursor movement and reports (CUP and DSR), screen features (DECOM, DECSTBM and
DECAWM), special graphics (SCS), and editing (EL and ICH). These original
probes use the following assertion patterns from
[esctest2](https://github.com/ThomasDickey/esctest2/tree/82893b9fcf97cedc5c856d70dc2fbfde8a3bc6bb/esctest/tests).
The harness runs its own sequences independently of either suite.

- `test_CUP_RespectsOriginMode` checks relative addressing. Here row three
  inside a region beginning at row two produces a report at row four.
- `test_DECSTBM_ScrollsOnNewline` checks scrolling inside margins. The
  animation retains the first row and moves BOTTOM up one row.
- `test_EL_2` clears the complete line without moving the cursor.
- `test_ICH_ExplicitParam` shifts CD right by two columns and preserves ab.

The SCS probe expects two horizontal lines. The wrap probe requires 80 X cells
and a wrapped continuation with one X. The driver compares all 20 screens at
each rate even when the terminal does not implement rectangular checksums.

## Linux results

The application selects Unicode 11. These are one-based row and column pairs.
All three packaged builds used Electron 45.2.1 under Xvfb. The 5.3 baseline
uses the runtime packaged by #424. The scoped builds come from #319 and #321.
All three rates agreed within each revision. The driver checked the running
generation against the requested label and recorded the renderer, active
Unicode version and SHA-256 of the loaded application archive in
`runtime.json`. The [structured reports](evidence/issue-353/) retain each build
identity, width samples and failed code points, checksum reply, cursor
positions, frames and screens. Identical rates share one set of observations
per build. Timing and timestamps are omitted.

| Capability                                | 5.3    | 5.5    | 6.0   |
| ----------------------------------------- | ------ | ------ | ----- |
| Renderer with WebGL disabled              | Canvas | Canvas | DOM   |
| Intermediate cell checks across all rates | 48/48  | 48/48  | 48/48 |
| DECRQCRA reply within one second          | None   | None   | None  |
| Double-width line wraps after 40 columns  | No     | No     | No    |
| Narrow width differences against wcwidth  | 5/12   | 0/12   | 0/12  |
| Joined emoji width differences            | 10/12  | 10/12  | 10/12 |
| Regional indicator width differences      | 0/12   | 0/12   | 0/12  |
| VS15 width differences                    | 12/12  | 12/12  | 12/12 |
| VS16 sequences differing from reference   | 12/12  | 12/12  | 12/12 |
| Plain controls differing from reference   | 0/12   | 0/12   | 0/12  |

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
| Erase a line after four cells                         | 1, 5  | 1, 5        |
| Insert two cells before CD                            | 1, 3  | 1, 3        |
| Two graphic or double-width characters                | 1, 3  | 1, 3        |
| Smooth scroll request at bottom                       | 24, 1 | 24, 1       |

The double-width request still advances by two ordinary columns for two
characters. A final cursor report cannot establish smooth animation or glyph
appearance. The styled difference has a short replay in a raw PTY.

```bash
printf 'A\033[36m\330\200\033[0m\033[6n'
```

The [sample manifest](../test/replay/width-samples.json) pins all 101
measurements, including successful ones. Each row gives the category, input
string, reference width, 5.3 advance and 5.5/6.0 advance. Every vertical delta
must be zero. In the isolated Python process, `width-samples.py` observes the
pinned ucs-detect comparison with a trace callback and restores the previous
trace on exit. It fails if the comparison cannot be identified uniquely. The
local `samples.json` records category, input, reference width, observed advance
and vertical delta in measurement order. Replacing one passing flag with
another of equal width fails the comparison.

The Linux end-to-end test launches the packaged application with `NO_COLOR=1`
and `CLICOLOR=0`. The seeded script preserves those preferences for the cursor
probe and unsets both only for ucs-detect. With `NO_COLOR=1`, the Blessed
library emitted no cursor movement for the reset. This produced cumulative
plain-control advances from 1 to 12. Every plain control must advance one
column independently. The combined VS16 category contains 12 sequences with
VS16 and 12 plain controls. Only the 12 sequences differ from the reference
after correction.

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
