# Reproduce terminal scale changes

The packaged xterm.js 6.0.0 candidate lost its selection when a zoom change
altered the row count. Both the Document Object Model (DOM) and WebGL renderers
reproduced the loss. The cursor, synthetic cells and returned glyph pixels
stayed stable. With the selection guard, the same packaged test retained the
original text and range through all four transitions.

## Preserve only an unambiguous selection

The [upstream selection service][selection] explicitly clears the selection
when the row count changes, referencing [xterm.js issue 5300][upstream].
Velocetty wraps the synchronous fit or resize in
[`resizeWithSelection`](../lib/utils/resize-selection.ts). Before the resize,
it records the selected cells and places a temporary xterm marker on each
physical row of every enclosing logical line in the normal buffer. Restoration
requires a changed row count, the same active buffer and no remaining
selection. When a block moves in scrollback, the guard follows its markers only
if they remain contiguous and every row still matches. The guard checks the
selected text after restoration and releases all markers, even if marker
registration was incomplete or the fit failed.

A selection can span hard line breaks, including Windows line endings. The
guard compares the selected text with the linear range and recalculates its
cell span at the new width. Newline characters contribute no cells. Across a
change in column count, unwrapped rows must retain their text and boundaries.
At the same width, the guard can also restore part of a soft-wrapped line. It
checks the unselected prefix and suffix rows of that line as well as the
selected rows and every wrap boundary.

The clipboard normalizes non-breaking spaces. The guard keeps the original cell
text for comparison and lets xterm trim only empty padding on the last row. A
populated trailing space is part of the record.

When a simultaneous pane close widens the grid, a complete selected record can
instead fit on one unwrapped row. In this case the first marker must remain in
place, and the whole row and selected cells must match the original record. A
partial record cannot use this exception. For example, in the #349 pool replay,
`P12345-1` spans seven cells on the first row and one on the second. Opening
another tab can shrink the pane from 15 rows to 13 while keeping its seven
columns. The guard can then restore the original eight-cell selection.

### Remaining selection limits for #456

The public xterm marker contract in 5.3 and 6.0 covers the normal buffer. An
alternate screen can redraw identical text in different cells without an anchor
that establishes ownership. The guard therefore leaves alternate screens alone.
It also skips a trimmed or incomplete chain, a partial wrap that reflows at a
different width, and a range where a narrower rectangular selection could yield
the same text. The public selection API does not expose the selection mode.
Matching text alone cannot resolve those cases.

A mouse drag ending at column zero of the next hard line includes a newline.
The packaged Linux regression drags across `ABC` into column zero of the row
containing `DEF`. It observes `ABC\n` and the endpoint `(0, 1)`. The public
`select(0, 0, term.cols)` call instead ends at `(term.cols, 0)` and returns
`ABC`. The guard leaves this case cleared if the resize loses it. Restoring
both the endpoint and the newline needs an upstream range setter or equivalent
public API.

The guard never replaces a surviving or new selection. If xterm clears an
unverifiable selection, it stays cleared. These cases remain gaps in #456. The
automated range tests exercise the public API through doubles. The packaged
replay evidence below covers only the specific ranges it exercised.

## Automated selection checks

The Linux `e2e-deep-linux` job discovers
`test/e2e-deep/resize-selection.e2e.ts` through `playwright.e2e.config.ts`. It
grows a real Electron pane and checks that the row count increases. A one-shot
resize listener reproduces the xterm.js 6 clearing behaviour on older packages.
The test checks both text and range for a stable selection. A second case
selects text that a narrower rectangle could also produce and checks that the
selection stays cleared. The separate `HIDPI_SCALE_CYCLE` trial below is opt-in
and does not run in that job.

The local command below passed all four properties with 1,000 examples each and
seed 456463. The generated cases cover horizontal spans, hard and soft line
breaks, marker moves and losses, failed fits and ambiguous rectangles. The
marker-loss property checks intact physical rows. The complete-record
unwrapping exception has separate regression examples.

```sh
FAST_CHECK_NUM_RUNS=1000 bun test test/unit/resize-selection.property.test.ts
```

## Run the existing replay driver

Follow the [Linux baseline](hidpi-baseline.md) to build the harness. Set
`HIDPI_EXECUTABLE` to the absolute path of the packaged Linux application and
`OUT` to a private scratch task directory. For example, run each command
separately with a fresh destination.

```sh
export HIDPI_SCALE_CYCLE=1 HIDPI_SWIFTSHADER=1
probe=test/replay/hidpi/run.ts
bun "$probe" "$OUT/webgl" wayland webgl
bun "$probe" "$OUT/dom" wayland dom
```

SwiftShader exercises software WebGL. Omit that option for native GPU trials.
For the legacy Canvas comparison use `canvas` with xterm.js 5.3.0. The probe
checks the requested renderer at baseline and before saving each scale sample.
New cycle summaries record the observed renderer in `renderer`. The archived
`scale-cycle.json` and `scale-fixed.json` files below predate that field. Their
directory names identify the trial, and the recorded backing measurements and
atlas observations provide additional evidence. Use `x11` with
`HIDPI_FORCE_SCALE=2` for a synthetic control. The `workspaceXterm` field
identifies the harness dependency. Verify the packaged renderer bundle
separately.

The driver first preserves the 800 × 400 baseline. It then makes room for
scrollbar and font rounding at 900 × 450, selects the final sentinel, and
cycles Linux zoom from 1.2 to 1.0 and back twice. The font stays at 14 and the
fixture is never written again. Each step waits for a resolution media query
event and pane fitting. It records actual device pixel ratio (DPR), CSS
dimensions, cell metrics, drawing buffers, selection range, frame and memory
samples, and observable atlas changes in `scale-N.json`. The final
`scale-cycle.json` records the selection outcome before the driver exits
unsuccessfully on selection loss.

Text backing dimensions must match the whole viewport within half a CSS pixel
plus one device pixel, rounded up. Each WebGL observation requires one live
buffer matching its canvas. DOM has no text canvas, so the device extent is an
estimate. The separate SIXEL image canvas remained at CSS resolution. The
installed image add-on sizes that layer from `dimensions.css.canvas`. Native
text results do not qualify image scaling. The image layer must match the
terminal's CSS dimensions and origin within one CSS pixel. Its backing must
match both the image extent and the terminal viewport at the measured scale.

The top 40 columns and eight rows cover strokes, box drawing, Braille,
combining characters, wide glyphs, emoji and ANSI colours. The driver counts
changed pixels between consecutive captures at each scale to calibrate
repeatability. It compares both revisited scales and checks a deliberately
stale backing buffer. The driver paints the smaller raster into a temporary
canvas with its original pixel dimensions, positions it over the live glyph
crop at the larger CSS extent and recaptures the composited window. The test
checks the canvas is undersized in both axes. It leaves xterm's atlas alone.
The baseline's separate `HIDPI_REFERENCE_1X` control doubles a 1× bitmap.

The packaged 5.3 Xvfb control at 2× changed 32,512 pixels with Canvas and
29,526 with SwiftShader WebGL. The repeated live crops were identical and both
retained the selection. The older table below used offline resampling for its
stale pixels.

## Observations on Ibara

The staged Linux x64 bundles matched their corresponding
`dist/app/renderer/bundle.js` files byte for byte. The table records the first
12 hexadecimal digits of each bundle's SHA-256 digest. Xvfb used a forced scale
of 2. WSLg negotiated scale 2 via Wayland with no forced scale. Electron 45.2.1
used SwiftShader for these trials. All repeated larger crops matched exactly.
Each stale crop exceeded the measured tolerance of zero.

| Package          | Renderer | Display       | Bundle         | Stale pixels | Selection |
| ---------------- | -------- | ------------- | -------------- | -----------: | --------- |
| 5.3.0            | Canvas   | Xvfb          | `534a2f0d1f46` | 40,978       | Retained  |
| 5.3.0            | WebGL    | Xvfb          | `534a2f0d1f46` | 41,246       | Retained  |
| 5.5.0            | WebGL    | Xvfb          | `5e516a40a1e4` | 47,279       | Retained  |
| 6.0.0            | WebGL    | Xvfb and WSLg | `341c946b89de` | 47,771       | Lost      |
| 6.0.0            | DOM      | Xvfb and WSLg | `341c946b89de` | 40,284       | Lost      |
| 6.0.0 with guard | WebGL    | Xvfb and WSLg | `914156974e75` | 47,771       | Retained  |
| 6.0.0 with guard | DOM      | Xvfb and WSLg | `914156974e75` | 40,284       | Retained  |

The [WebGL record](evidence/hidpi-scale/webgl/scale-cycle.json) shows four
atlas changes and the [DOM record](evidence/hidpi-scale/dom/scale-cycle.json)
shows no observable atlas. Both WSLg trials started with 19 rows and changed to
24. The selected `HIDPI-END` vanished from the selection on that first
transition. The sentinel remained in the same cells. Each evidence directory
includes the smaller and larger native crops and the stale control.

In the independent 1× to 2× Xvfb test, the enlarged baseline differed by 68,344
pixels on WebGL and 42,932 on DOM. Both controls were rejected before the zoom
cycle failed on selection loss.

For the comparison, a separate checkout of #434 at `5ab00c55` received only the
terminal integration and the selection guard. The staged dependencies and V8
snapshots came from that checkout's baseline. The build rebuilt native
dependencies. The [fixed WebGL](evidence/hidpi-scale/webgl/scale-fixed.json) and
[fixed DOM](evidence/hidpi-scale/dom/scale-fixed.json) records retain the
selected range from column 0 to 9 on row 13. All five crop hashes for each
renderer matched the corresponding unmodified run, so the same stored images
illustrate both versions.

These captures measure application pixels only. Native GPU and compositor
capture, mixed displays, non-empty scrollback, hidden panes, context loss, pool
eviction and performance thresholds remain open for #456 and #458. The observed
memory and frame samples include capture overhead.

[selection]: https://github.com/xtermjs/xterm.js/blob/6.0.0/src/browser/services/SelectionService.ts#L156-L163
[upstream]: https://github.com/xtermjs/xterm.js/issues/5300

## Wrapped selection during pool turnover

The #349 packaged Linux probe selected a complete numbered PTY record across
two rows. On the xterm.js 6.0.0 migration build, the second tab reduced all
three established panes from 15 rows to 13. All three selections disappeared on
DOM and software WebGL. Preserving same-width wraps fixed this transition, but
closing the tab and split together still lost the selection when a seven-column
pane widened enough to contain the entire record on one row.

The integration build with both checks passed all eight combinations of DOM or
software WebGL, short or stress replay, and settled or rapid closure. This was
a local integration of the selection guard with the migration build. The
ordinary 5.3 package alone cannot qualify the xterm.js 6 behaviour.
