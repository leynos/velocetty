# Glyph atlas turnover

Use the [filmstrip environment](synchronized-filmstrip.md). Set `APP` to the
absolute path of the unpacked executable and `OUT` to a private scratch
directory. Each invocation creates its own new subdirectory.

```bash
xvfb-run -a bun test/replay/atlas.ts "$OUT/webgl" packaged "$APP" webgl 6.0
xvfb-run -a bun test/replay/atlas.ts "$OUT/dom" packaged "$APP" dom 6.0 --stress
```

Use the matching revision (`5.3`, `5.5` or `6.0`). Choose `canvas` for the
earlier Canvas fallback. For a development build, replace `packaged "$APP"` with
`"$ENTRY" "$ELECTRON"`. The short case runs two cycles and `--stress` runs
ten. The launcher uses a disposable profile, a sleeping shell, a one-context
pool and SwiftShader. Direct xterm writes isolate painting from pseudo-terminal
delivery.

## Checkpoints

- `cycle.ansi` contains the initial frame, 32 pressure pages and one return.
  Its pinned SHA-256 is
  `4e8d1efb231cc8f870ed052c6433a055829019a2341061a396491d6e8de82c8b`. For
  successive cycles the probe repeats the pressure and return bytes. The atlas
  clear and final window interactions require the probe.
- `initial.json` records the expected and measured text, cell widths and cursor,
  plus the grid, renderer, scale, Unicode version, requested font and browser
  font sample. The probe checks Unicode 11 and DejaVu Sans Mono at 14 CSS
  pixels. Keep the host font packages and display settings fixed. Inspect
  `initial.png` for missing glyphs before judging the returning picture.
- The first row stays fixed. The next 16 rows combine all 256 Braille patterns
  with quadrants, box drawing, combining marks, CJK and emoji. Colours and
  styles create atlas pressure. The `END` cursor must reach column 3, row 17
  (zero-based). Each wide character must occupy two cells of widths 2 and 0.
- `stale.png` retains the last pressure page before the first clear. Its text,
  widths and cursor still match the reference. Its colours must change the
  picture hash. The unit test also checks that a stale hash fails the return
  assertion independently of changed text, width or cursor.
- After each clear, `0.json`, `1.json` and subsequent numbered reports compare
  the returning page with the original. Each corresponding PNG covers the
  terminal screen. Compare hashes within the same run. Cross-version geometry
  and rasterization can differ. The reports sample process working sets in KiB
  and record canvas additions on the initial add-on. An addition measures
  allocation. It cannot establish which texture was evicted.
- On the last WebGL cycle two visible panes compete for one slot. Record
  the second pane's renderer, then close the split and require the original
  pane to return on WebGL. DOM and Canvas use a tab round trip with zero WebGL
  contexts. Opening a second tab before the fallback reference keeps the tab
  bar's geometry stable.

On a mismatch retain the trace, initial, stale and failing JSON and PNG files
together. Repeat against the preceding package with matching fonts, backend and
scale before attributing a regression to the migration.

## Packaged observations

The Linux Xvfb runs used a device pixel ratio of 1.2. Chromium reported
Bitstream Vera Sans, Droid Sans Fallback and DejaVu Sans for the stationary
sample. Fontconfig listed no face for U+1F310 on this host. Stable pictures
therefore leave emoji coverage open, as well as physical GPU behaviour.

All 30 returning screenshots matched their corresponding initial images, with
unchanged text, widths and cursor. Feeding the seven stale screenshots to the
return assertion rejected all seven despite matching glyph text and widths.
Each WebGL split had one live context. The active split sampled DOM on 6.0 and
WebGL on the earlier packages. All three original panes returned on WebGL.
These samples do not establish the duration of the fallback.

| Package | Renderer | Returns | Canvas additions | First / last working set (KiB) |
| ------- | -------- | ------: | ---------------: | -----------------------------: |
| 5.3     | Canvas   | 2       | 44               | 853,344 / 910,012              |
| 5.3     | WebGL    | 2       | 10               | 841,024 / 870,756              |
| 5.5     | Canvas   | 2       | 32               | 860,936 / 895,120              |
| 5.5     | WebGL    | 2       | 8                | 833,604 / 862,096              |
| 5.5     | DOM      | 2       | No atlas         | 777,512 / 787,352              |
| 6.0     | DOM      | 10      | No atlas         | 771,556 / 826,132              |
| 6.0     | WebGL    | 10      | 16               | 817,936 / 890,944              |

The working sets sum Electron process samples after the first and last returns.
The last sample includes the split or extra tab interaction. Shared pages may
count more than once. The 6.0 WebGL samples peaked at 906,084 KiB. Different
cycle counts and changing pane counts prevent a leak or performance verdict
from these totals alone.
