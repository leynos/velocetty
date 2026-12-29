# Glyph atlas turnover

Use the [filmstrip environment](synchronized-filmstrip.md). Set `APP` to the
unpacked executable and `OUT` to a private scratch directory. Each invocation
creates its own new subdirectory. WebGL also creates a sibling directory with
the suffix `-fallback-reference`.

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

The Linux measurements used Fedora 43 with DejaVu Sans and DejaVu Sans Mono
2.37-26.fc43, Google Droid Sans 20200215-23.fc43 and the Google Noto emoji font
20260921-1.fc43. Install Fontconfig for `fc-list`. To use extracted RPMs
without installing them, point `FONTCONFIG_FILE` at a configuration file
including `/etc/fonts/fonts.conf` and the absolute directory containing the
extracted fonts. Omit the variable to restore normal font lookup. The original
host lacked a font for U+1F310.

The probe checks Unicode 11, DejaVu Sans Mono at 14 CSS pixels and Chromium's
platform font counts across the entire character set in normal, bold and italic
text. Each sample requires 141 glyphs from the corresponding regular, bold or
oblique DejaVu Sans Mono face, 512 from DejaVu Sans and 17 each from Droid Sans
Fallback and the Noto emoji face. For each style, the selected files must cover
every code point. `atlas-fonts.ts` pins their SHA-256 digests. `initial.json`
records the face names, file names, digests and Fontconfig character maps.
Inspect `initial.png` for rasterization errors even when coverage passes.

## Checkpoints

- `initial.json` records the build identity, archive digest, expected and
  observed text, widths, cursor, grid, renderer, scale and font sample. The
  first row stays fixed. The next 16 combine all 256 Braille patterns, ten
  quadrants, 48 box-drawing characters, 16 combining sequences, 16 CJK
  characters and 16 emoji. The `END` cursor must reach column 3, row 17
  (zero-based). Wide characters occupy two cells of widths 2 and 0.
- `cycle.ansi` contains the initial frame, 32 pressure pages and one return.
  Its SHA-256 is
  `01c3241c2c43e41fada61e82419b35a3b798ec09693ad0a30a948e6262ba84ae`. For WebGL
  insert `pressure.ansi` after the initial frame once. Its 96 RGB pages have
  SHA-256 `66729b1b31824d4ff63ca9e2c6229c59efc7dec5380f0b0fd96c40e60daa8297`.
  Each row alternates bold and italic on successive pages. The probe waits for
  paint between pages.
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
  changes colour and style, then returns to the reference. It checks the
  fallback renderer and live context count again. After closing the split it
  compares the original pane with its pre-split image before writing anything
  else. DOM and Canvas use a tab round trip with zero contexts. The initial tab
  warm-up keeps tab bar geometry stable.
- After the WebGL trial closes, the same build renders a fresh split with
  WebGL disabled. The reference pane takes the measured grid dimensions and
  draws the original workload independently. A full-height crop spanning
  approximately 60 columns includes all 44 occupied cells. Both fallback
  captures must match the reference grid, scale and crop hash exactly.

The probe saves each PNG and its observed JSON before verification, including
`fallback`, `fallback-return` and `before-repaint`. On a mismatch retain both
directories, including the trace, reference and failing captures. Repeat
against the preceding package with matching fonts, backend and scale before
attributing a regression to the migration.

## Packaged observations

The first independent 6.0 DOM control fitted 103 columns and 23 rows, while the
evicted pane had 104 columns and 23 rows. The crop hashes differed even though
the text, cell widths and cursor matched. The probe rejected that comparison.
It now sizes only the control pane to the observed grid.

At device pixel ratio 1.2 all 30 returning screenshots matched their initial
images, with unchanged text, widths and cursor. All seven captured stale
controls failed the return assertion as expected. All seven restoration
screenshots matched before repainting. Each WebGL pane recovered its slot.

With matching grids, all six fallback crops and their full screenshots matched
the independent controls. Canvas used 104 columns and 22 rows on 5.3, then 104
columns and 23 rows on 5.5. The 6.0 DOM comparison passed at 104 columns and 23
rows. All three WebGL runs recorded 24 canvas removals before the first forced
clear.

| Version | Renderer | Cycles | First return added / removed | First / final working set (KiB) |
| ------- | -------- | ------ | ---------------------------- | ------------------------------- |
| 5.3     | Canvas   | 2      | 52 / unavailable             | 890,020 / 917,192               |
| 5.3     | WebGL    | 2      | 55 / 24                      | 1,029,860 / 1,030,316           |
| 5.5     | Canvas   | 2      | 40 / unavailable             | 879,328 / 875,272               |
| 5.5     | WebGL    | 2      | 53 / 24                      | 1,028,488 / 1,021,040           |
| 5.5     | DOM      | 2      | No atlas                     | 822,224 / 825,076               |
| 6.0     | DOM      | 10     | No atlas                     | 816,404 / 826,668               |
| 6.0     | WebGL    | 10     | 53 / 24                      | 1,042,868 / 1,069,912           |

Across ten single-pane returns, 6.0 DOM increased by 10,264 KiB and WebGL by
27,044 KiB. Both decreased on some intervening cycles. The WebGL maximum was
1,069,912 KiB on the tenth return. The totals sum Electron process working sets
and can count shared pages more than once. They show growth over this interval.
A longer run with allocation tracing would be needed to distinguish cache
growth from a leak. These software-rendered measurements leave physical GPU
behaviour open.
