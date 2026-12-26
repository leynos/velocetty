# Compare terminal cursor replies

Use the [Electron replay baseline](baud-to-the-bone-baseline.md) and a separate
checkout per runtime. The harness uses the application's real Bash PTY on
Linux. It pins the grid to 80 columns by 24 rows and disables later refits. It
reads device status reports (DSR) under raw mode. A fresh evidence directory
prevents a failed run from picking up stale JSON.

Install the locked Bun dependencies. Supply the absolute paths to the built
application entry and matching Electron binary. Set `EVIDENCE` to a new
subdirectory of an expiring scratch task. Select `5.3` or `5.5` as appropriate.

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

## Linux Canvas results

The application selects Unicode 11. These are one-based row and column pairs.
Both builds used Electron 45.2.1 under Xvfb. The 5.3 baseline is d10ddae8. The
scoped build is the #319 package migration. All three rates agreed within each
revision.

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
U+0600 through U+0604 differed from the reference in 5.3 and agreed in 5.5.
Both runs retained differences for emoji variation selectors and joined emoji.
These results characterize compatibility. They do not imply full support for
the reference Unicode version. The #321 cursor reports were byte-for-byte
identical to 5.5 at all three rates.
