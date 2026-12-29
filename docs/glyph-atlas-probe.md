# Glyph atlas turnover

Use the [filmstrip environment](synchronized-filmstrip.md). Set `APP` to the
unpacked executable and `OUT` to a private scratch directory. Each invocation
creates its own new subdirectory. WebGL also creates a sibling directory with
the suffix `-fallback-reference`.

```bash
xvfb-run -a -s '-screen 0 1600x1200x24' bun test/replay/atlas.ts "$OUT/webgl" packaged "$APP" webgl 6.0
xvfb-run -a -s '-screen 0 1600x1200x24' bun test/replay/atlas.ts "$OUT/webgl-5-5" packaged "$APP" webgl 5.5
xvfb-run -a -s '-screen 0 1600x1200x24' bun test/replay/atlas.ts "$OUT/dom" packaged "$APP" dom 6.0 --stress
```

Use the matching revision (`5.3`, `5.5` or `6.0`). The reference renderer must
be Canvas for 5.3 and DOM for 6.0. For 5.5, the probe selects Canvas or DOM
from the mounted fallback it observes after WebGL yields its slot. This covers
both the #418 Canvas build and the #423 DOM fallback build without inferring
their fallback from the xterm version. For a development build, replace
`packaged "$APP"` with `"$ENTRY" "$ELECTRON"`. The short case runs two cycles
and `--stress` runs ten. The launcher uses a disposable profile, a sleeping
shell, a one-context pool and SwiftShader. Direct xterm writes isolate painting
from pseudo-terminal delivery. Between fallback samples, the probe closes the
split to release its context slot, lets the original pane reacquire WebGL, then
opens a fresh split. A passive retry cannot evict the current slot owner.

## Packaged application gate

Use the matching unpacked Linux build and the fonts below. The general
end-to-end suite skips this check unless supplied with an atlas executable. The
dedicated stress command requires the package and runs ten cycles. Use fresh
output paths for every run.

```bash
export ATLAS_APP="$APP" ATLAS_REVISION=5.5
export ATLAS_OUTPUT="$OUT/short"
RUN_E2E=1 xvfb-run -a -s '-screen 0 1600x1200x24' bun test test/e2e/atlas.e2e.test.ts
export ATLAS_OUTPUT="$OUT/stress"
xvfb-run -a -s '-screen 0 1600x1200x24' bun run test:atlas:stress
bun run test:atlas:mutations
```

The packaged test checks the cursor, widths and stored image digest on each
return. Both fallback crops must match an independently mounted reference. The
last command substitutes a constant, the whole frame and the first crop digest
in separate Bun processes. Each must fail the changed-crop assertion. The
source files stay untouched.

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
every code point. `atlas-coverage.ts` pins their SHA-256 digests.
`initial.json` records the face names, file names, digests and Fontconfig
character maps. Inspect `initial.png` for rasterization errors even when
coverage passes.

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
  When WebGL exposes removal events, the first return must show more removals
  than the initial reference. A non-zero starting count alone cannot pass.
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

## Discrepancies and replay evidence

The [5.5 pre-handoff image](evidence/issue-346/webgl-55-pre-handoff.png) shows
the last saved stale frame before the #423 timeout. Its matching `stale.json`
records 105 columns and 49 rows. The PNG measures 876 × 818 pixels. Two
development trials based on `91b3eab1` reported "Original did not reacquire the
slot" in `awaitFallback`. The intermediate selector was uncommitted. The split
still held the only WebGL slot, so the passive retry waited. No post-timeout
image was captured.

To replay the handoff, use the 5.5 WebGL command above with the #423 package
(`app.asar` SHA-256
`f400840f4b670b46ec9a0d1d05157ad89202dd49c23e50643ec757fa67e14748`). Compare
the original sequence at `91b3eab1` with `52235f1c` in separate output
directories. Releasing capacity first gave matching 104×23 DOM fallback and
reference captures. The 5.5 Canvas control also passed.

The [sanitized observations](evidence/issue-346/observations.json) include
expected text, widths, cursor, input digests, archive identities, screenshot
hashes and the browser error. The images contain only synthetic glyphs.

### Interrupted 5.3 WebGL trial

During concurrent trials, Playwright reported that the target page, context or
browser had closed while painting the pressure sweep. Only the
[initial frame](evidence/issue-346/webgl-53-initial.png) was saved. Neither
return completed, so there is no screenshot at the instant of closure. The same
package and inputs on a separate Xvfb display produced two returns identical to
the saved frame. The cause remains unknown. These observations do not establish
a migration regression.

To replay the earlier workload, use the probe from commit `9ecebc87` and the
5.3 package identified in the observations. The current workload rotates styles
and therefore has different trace digests.

```sh
xvfb-run -a -s '-screen 0 1600x1200x24' bun test/replay/atlas.ts "$OUT/old" packaged "$APP" webgl 5.3
```

### Different 6.0 DOM grids

The [first independent control](evidence/issue-346/dom-60-control-103.png)
fitted 103 columns and 23 rows. The
[evicted pane](evidence/issue-346/dom-60-fallback-104.png) had 104 columns and
23 rows. The crop hashes differed even though the text, cell widths and cursor
matched. The probe rejected that comparison. It now sizes only the control pane
to the observed grid. At 104 columns the independent control matched the
original fallback image byte for byte.

To replay the failed comparison without Electron, run this command from the
repository root. The same return check used by the live probe should throw
`Returning page differs`.

```sh
bun -e '
  import {digest} from "./test/replay/digest";
  import {verifyReturn} from "./test/replay/glyphs";
  const crop = async name => digest(await Bun.file("docs/evidence/issue-346/" + name + ".png").bytes());
  verifyReturn(await crop("dom-60-control-103"), await crop("dom-60-fallback-104"));
'
```

## Packaged observations

At device pixel ratio 1.2 all 30 returning screenshots matched their initial
images, with unchanged text, widths and cursor. All seven captured stale
controls failed the return assertion as expected. All seven restoration
screenshots matched before repainting. Each WebGL pane recovered its slot.

With matching grids, all six fallback crops and their full screenshots matched
the independent controls. Canvas used 104 columns and 22 rows on 5.3, then 104
columns and 23 rows on 5.5. The 6.0 DOM comparison passed at 104 columns and 23
rows. All three WebGL runs recorded zero removals at the initial capture and 24
at the first return, before the first forced clear.

| Version | Renderer | Cycles | First return added / removed | First / final working set (KiB) |
| ------- | -------- | ------ | ---------------------------- | ------------------------------- |
| 5.3     | Canvas   | 2      | 52 / unavailable             | 891,116 / 906,168               |
| 5.3     | WebGL    | 2      | 55 / 24                      | 1,016,236 / 998,828             |
| 5.5     | Canvas   | 2      | 40 / unavailable             | 872,220 / 888,480               |
| 5.5     | WebGL    | 2      | 53 / 24                      | 1,017,980 / 996,324             |
| 5.5     | DOM      | 2      | No atlas                     | 811,448 / 822,292               |
| 6.0     | DOM      | 10     | No atlas                     | 814,680 / 824,168               |
| 6.0     | WebGL    | 10     | 53 / 24                      | 1,021,480 / 1,079,752           |

Across ten single-pane returns, 6.0 DOM increased by 9,488 KiB and WebGL by
58,272 KiB. Both decreased on some intervening cycles. The WebGL maximum was
1,079,752 KiB on the tenth return. The totals sum Electron process working sets
and can count shared pages more than once. They show growth over this interval.
A longer run with allocation tracing would be needed to distinguish cache
growth from a leak. These software-rendered measurements leave physical GPU
behaviour open.
