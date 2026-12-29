# Glyph atlas turnover

Use the [filmstrip environment](synchronized-filmstrip.md). Set `APP` to the
unpacked executable and `OUT` to a private scratch directory. Each invocation
creates its own new subdirectory.

```bash
xvfb-run -a -s '-screen 0 1600x1200x24' bun test/replay/atlas.ts "$OUT/webgl" packaged "$APP" webgl 6.0
xvfb-run -a -s '-screen 0 1600x1200x24' bun test/replay/atlas.ts "$OUT/dom" packaged "$APP" dom 6.0 --stress
```

Use the matching revision (`5.3`, `5.5` or `6.0`). Choose `canvas` for the
earlier Canvas fallback. For a development build, replace `packaged "$APP"` with
`"$ENTRY" "$ELECTRON"`. The short case runs two cycles and `--stress` runs
ten. The launcher uses a disposable profile, a sleeping shell, a one-context
pool and SwiftShader. Direct xterm writes isolate painting from pseudo-terminal
delivery.

## Font prerequisites

The Linux measurements used Fedora 43 with DejaVu Sans Mono 2.37-26.fc43 and
the Google Noto emoji font 20260921-1.fc43. To use extracted RPMs without
installing them, point `FONTCONFIG_FILE` for the test process at a fontconfig
file including `/etc/fonts/fonts.conf` and the absolute directory containing
the extracted fonts. Omit the variable to restore normal font lookup. The
original host lacked a font for U+1F310.

The probe checks Unicode 11, DejaVu Sans Mono at 14 CSS pixels and Chromium's
platform font counts across the entire character set. It requires 141 glyphs
from DejaVuSansMono, 512 from DejaVuSans and 17 each from DroidSansFallback and
the Noto emoji face. A substitution or count change fails before the
comparison. This sample checks the browser's font selection. Inspect
`initial.png` for rasterization errors, particularly in styled runs.

## Checkpoints

- `initial.json` records the build identity, archive digest, expected and
  observed text, widths, cursor, grid, renderer, scale and font sample. The
  first row stays fixed. The next 16 combine all 256 Braille patterns, ten
  quadrants, 48 box-drawing characters, 16 combining sequences, 16 CJK
  characters and 16 emoji. The `END` cursor must reach column 3, row 17
  (zero-based). Wide characters occupy two cells of widths 2 and 0.
- `cycle.ansi` contains the initial frame, 32 pressure pages and one return.
  Its SHA-256 is
  `9a5838e5ac1271338904507517511f0fc50f1659b15d3c1f60a76a08f9507745`. For WebGL
  insert `pressure.ansi` after the initial frame once. Its 96 RGB pages have
  SHA-256 `9d99b536bb246f652549df8b69d3f4185289734ebd3b38f711a1b29b461ef05c`.
  The probe waits for paint between pages.
- `stale.png` retains the last pressure page. The text, widths and cursor
  still match the reference. The same assertion used for the returning image
  must reject the captured stale image hash.
- Even-numbered cycles starting at zero return without clearing the atlas.
  On WebGL the first return requires canvas removal when that event is exposed.
  Allocation alone cannot prove turnover. Removal may reflect a page merge and
  cannot identify an individual evicted glyph. Odd-numbered cycles explicitly
  clear the atlas before returning.
- Each numbered JSON report records the process working sets in KiB before
  any pane changes. The corresponding PNG covers the terminal screen. Compare
  hashes within one run because geometry and rasterization vary across builds.
- After all cycles, two visible WebGL panes compete for one slot. The probe
  waits for the original pane to yield the slot, checks its fallback image,
  changes the colours and returns to the reference. It checks the fallback
  renderer and live context count again. After closing the split it compares
  the original pane with its pre-split image before writing anything else. DOM
  and Canvas use a tab round trip with zero contexts. The initial tab warm-up
  keeps tab bar geometry stable.

On a mismatch retain the trace, initial, stale and failing JSON and PNG files
together. Repeat against the preceding package with matching fonts, backend and
scale before attributing a regression to the migration.

## Packaged observations

At device pixel ratio 1.2 all 30 returning screenshots matched their initial
images, with unchanged text, widths and cursor. All seven captured stale
controls failed the return assertion as expected. Each WebGL trial recovered
WebGL after the split. The fallback comparison used Canvas on 5.3 and 5.5, and
DOM on 6.0. All seven pre-write restoration comparisons matched.

| Version | Renderer | Cycles | First return added / removed | First / final working set (KiB) |
| ------- | -------- | ------ | ---------------------------- | ------------------------------- |
| 5.3     | Canvas   | 2      | 28 / unavailable             | 871,932 / 888,920               |
| 5.3     | WebGL    | 2      | 49 / 20                      | 1,029,600 / 1,052,576           |
| 5.5     | Canvas   | 2      | 24 / unavailable             | 867,188 / 866,456               |
| 5.5     | WebGL    | 2      | 47 / 16                      | 992,956 / 995,860               |
| 5.5     | DOM      | 2      | No atlas                     | 794,384 / 813,160               |
| 6.0     | DOM      | 10     | No atlas                     | 821,832 / 834,308               |
| 6.0     | WebGL    | 10     | 47 / 16                      | 1,025,936 / 1,050,764           |

Across ten single-pane returns, 6.0 DOM increased by 12,476 KiB and WebGL by
24,828 KiB. Both decreased on some intervening cycles. The WebGL maximum was
1,070,336 KiB on the ninth return. The totals sum Electron process working sets
and can count shared pages more than once. They show growth over this interval.
A longer run with allocation tracing would be needed to distinguish cache
growth from a leak. These software-rendered measurements leave physical GPU
behaviour open.
