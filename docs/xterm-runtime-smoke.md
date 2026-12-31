# Verify the Electron runtime before migrating xterm

The Linux fast lane runs `rapid-cli.ts` with a hidden tab and checks the saved
frame digests against the report. The deep lane runs `packaged.ts` to check the
installed PTY before and after resizing and on shell exit. The standalone
`main.mjs` fixture remains a manual check because it installs xterm 6
separately from the locked application dependencies.

Use the [5.3 replay baseline](baud-to-the-bone-baseline.md) for parser and
presentation comparisons. Keep that checkout available. The disposable fixture
below exercises xterm 6 independently of application integration. Run from the
worktree root after preparing the locked Electron installation.

```bash
(
  set -eu
  mkdir -p target/fixture
  cp test/runtime-smoke/{fixture.html,fixture.js,main.mjs} target/fixture/
  (
    cd target/fixture
    echo '{"private":true}' > package.json
    bun add --ignore-scripts --exact @xterm/xterm@6.0.0 @xterm/addon-webgl@0.19.0
    bun build fixture.js --outfile bundle.js
  )
  profile=$(mktemp -d "$PWD/target/profile.XXXXXXXX")
  timeout 150 xvfb-run -a node_modules/electron/dist/electron \
    --no-sandbox --user-data-dir="$profile" --use-angle=swiftshader \
    target/fixture/main.mjs
  timeout 135 xvfb-run -a bun test/runtime-smoke/packaged.ts "$PWD/dist/linux-unpacked/hyper"
)
```

Run only with trusted local inputs. The second command needs a staged Linux
application with native modules built for the pinned Electron ABI. Use a clean
profile directory for each comparison. Production manifests and dependency
resolutions stay unchanged.

On Linux x64, Electron 45.2.1 reported Chromium 156.0.8078.75. The scoped
fixture found the DOM renderer, activated WebGL, resized to 50 columns and read
back the text written across the transition. Chromium warned about deprecated
automatic fallback to software WebGL. This test covers SwiftShader only. No
Electron upgrade was needed.

The 5.3 packaged binary launched with electron-mksnapshot 45.2.1 and node-pty
1.1.0. Bash reported 16 rows by 62 columns through the PTY before the resize
and 17 by 76 afterwards. Exiting Bash closed the window. The test selects a
clean Bash session without profile scripts. An earlier probe using the default
shell timed out waiting for dimensions.

The 28 December 2026 repeat on Ibara under Xvfb used a separate profile and the
same runtime versions. The shell and mounted terminal agreed at both sizes,
initially 16 rows by 57 columns and then 17 rows by 76 columns in the 650 × 400
window. Initial geometry varies with the display. The probe waits for the
renderer grid to change, then compares the live PTY dimensions with the mounted
grid. An arbitrary change in the shell dimensions cannot pass.

## Check visible output during redraws

The isolated xterm.js 6 fixture reads visible DOM text and captures the
terminal rectangle before and after writing a glyph. It counts a pixel as
changed when any RGB channel differs by more than 8. A zero count therefore
means no pixel exceeded that channel threshold, not exact image equality. On
Ibara the glyph changed 104 pixels with the DOM renderer and 95 with WebGL.
Both blank controls had zero pixels above the threshold.

The fixture checks DOM first, then activates WebGL and repeats the same
sequence. Each clear gets a separate write and two animation frames before
capture. Without brackets the clear must expose the blank image. Inside DEC
private mode 2026 it must still show A. Each of four further writes redraws 32
digits and a final letter. The parser reported B, C, D and E in order. The
released image matched an independent rendering of E. A separate update writes
R and omits the terminator. The probe checks that the mode clears without
another write and compares the recovered frame with an independent R.

| Renderer | Unbracketed clear | Held clear | Held B to E | Released E | Held R | Recovered R |
| -------- | ----------------- | ---------- | ----------- | ---------- | ------ | ----------- |
| DOM      | 70                | 0          | 0 each      | 101        | 0      | 102         |
| WebGL    | 69                | 0          | 0 each      | 100        | 0      | 100         |

_Table 1. Changed pixels during xterm.js 6.0 redraws._

Counts are pixels above the channel threshold compared with A. The frozen 5.3
trace remains unchanged.

### Packaged DEC 2026 repeat on 30 December 2026

Ibara ran the Linux x64 build of #434 at `a3478c24` under WSL2, Xvfb and
SwiftShader. A fresh `make build-fast` reproduced the existing `app.asar`. All
18 reports identified xterm 6.0 and the same SHA-256 digest, checked again
after each run.

```text
0efdfd6aa36cfd4506a07345edcb08edd1f4ba1346f0e0a7866d407212c0472b
```

The previous #432 archive (`0f1cfc09`) and the earlier #434 comparison
(`942cfc9c`) are separate builds. To repeat this check, use #432 at `6ce4080d`,
which includes the #424 filmstrip probe. Set `APP` to the absolute path of the
candidate `dist/linux-unpacked/hyper` and `OUT` to a fresh scratch directory.
Run from the probe checkout with its dependencies installed.

```bash
set -eu
unset WAYLAND_DISPLAY
for probe in synchronized abandoned-update; do
  for renderer in dom webgl; do
    xvfb-run -a -s '-screen 0 1920x1200x24' bun "test/replay/$probe.ts" \
      "$OUT/$probe-$renderer" packaged "$APP" "$renderer" 6.0
  done
done
```

**Buffer.** In all six pairs the first line advanced from `STABLE A` to empty,
then `READY` with a trailing space after the first byte of é, then `READY é B`.
This held for both bracketed and unbracketed writes.

**Atomic presentation.** The unbracketed clear and partial write produced two
distinct images. Both synchronized samples retained the initial image. Both
final images matched the independent reference twice consecutively, with the
first match inside one second. Omitting B changed the reference. The table
gives PNG SHA-256 prefixes. The two control columns show the unbracketed
intermediate images.

| Renderer and state | Initial and held | Control clear | Control partial | Final and reference |
| ------------------ | ---------------- | ------------- | --------------- | ------------------- |
| DOM initial        | d8204de1         | 9a9224c3      | fce68d79        | 1e467425            |
| DOM resized        | bb3dc2df         | 133e76a3      | af4ab0d4        | 49c16786            |
| DOM restored       | 7a8c1272         | 133e76a3      | 6c8d2c0e        | cba1b1f5            |
| WebGL initial      | d89397d0         | e9ef6817      | 5ef0a2ce        | 848eb27a            |
| WebGL resized      | 6fd10080         | 0c9bcea9      | ff7110b0        | 69d63797            |
| WebGL restored     | 6066b345         | 0c9bcea9      | ffe08a41        | 98b8443d            |

_Table 2. Packaged xterm.js 6.0 frame hashes during synchronized updates._

**Recovery.** With the tab shown or hidden, omitted and late terminators
produced the expected `RECOVER` text and matched independent images on DOM
(`6796da04ab5d`) and WebGL (`09636fdf789d`). The next synchronized update and a
sibling shell's repaint after exit also matched their references. A controlled
clock separately confirmed that the mode was active at 999 ms and clear at
1,001 ms while shown, hidden and restored.

These single-cycle software samples cannot rule out flashes between captures or
qualify physical GPUs. The release hold in #444 still applies.

## Short xterm 5.3 rapid PTY comparison

`test/runtime-smoke/rapid-cli.ts` sends a separate 447-byte synthetic PTY
payload with 32 successive redraws inside one DEC private mode 2026 block. It
then writes a final sentinel and leaves the cursor at a known position. The
payload has its own SHA-256 in each report; it does not change
`synthetic-v1/trace.bin` or its manifest.

First complete the
[replay setup](developers-guide.md#real-electron-terminal-replay). Check for
`dist/app/e2e-entry.mjs`, `node_modules/electron/dist/electron`, Xvfb,
`python3`, `icewm`, DejaVu Sans Mono and Bitstream Vera. The launcher sets
`RUN_E2E=1` and loads `test/replay/fonts.conf`.

Run two isolated trials per surface mode from the worktree root. Set `OUT` to a
new evidence directory in the Velocetty scratch sidecar, and make sure `icewm`
is available on `PATH`:

```bash
(
  : "${OUT:?Set OUT to a new scratch evidence directory}"
  mkdir -p "$OUT" || exit 1
  for trial in 1 2; do
    for mode in visible hidden minimized over-pool; do
      destination="$OUT/$mode/$trial"
      mkdir -p "$destination" || exit 1
      nice -n 15 python3 test/replay/bounded_xvfb.py 130 sh -ec \
        'icewm >/dev/null 2>&1 & exec bun --no-install test/runtime-smoke/rapid-cli.ts "$1" "$2"' \
        rapid "$destination" "$mode" > "$destination/run.log" 2>&1 || exit 1
    done
  done
)
```

Each trial checks that the visible reference changed from a blank screen. It
then resets the terminal and records a blank parser state and a PNG that
differs from the reference before hiding the surface. Glyph and adjacent blank
control checks use the captured device-pixel ratio and screen clip origin to
map each parser cell to its raster region. After delivery and restoration, the
final parser state, cursor, grid, buffer, cell state and image must match the
reference. A stale reference image at the start fails the trial.

The image check requires a multi-pixel stroke across both axes in each expected
glyph cell; a single changed pixel does not qualify. The screenshot's clip
origin and observed device-pixel ratio still locate the cells. A saved
synthetic Electron capture checks that mapping without relaunching Electron.
This is evidence of visible marks, not a recognition test for the letter shapes.

For hidden-tab trials, `presentation.deliveryActivity` records whether the
original pane is active just before the write and after acknowledgement. Either
value being true fails the trial. Other modes report `null`.

Schema version 2 reports upper bounds. The driver observes the parser after
restoring the pane, waits for geometry and opacity to settle, then timestamps
the completed capture before saving the PNG. These observations may lag the
parser callback and the first current frame. The report also records writer
acknowledgement, callback lag, frame intervals, working sets and WebGL contexts.

The final eight-run comparison on Ibara used xterm 5.3.0, node-pty 1.1.0,
Electron 45.2.1 and Chromium 156.0.8078.75. Xvfb reported a 640 × 480 display
at scale 1; the application viewport was 540 × 380 with device-pixel ratio 1.2.
Each mode passed its parser text, cursor, grid, buffer, cell-state and exact
image checks twice.

_Table 1. Observed timing ranges on Ibara in milliseconds._

| Mode       | Delivery to parser observation | Restore to parser observation | Restore to capture completion |
| ---------- | -----------------------------: | ----------------------------: | ----------------------------: |
| Visible    | 62.5–63.2                      | —                             | —                             |
| Hidden tab | 91.1–96.2                      | 65.1–70.2                     | 742.7–760.6                   |
| Minimized  | 34.1–39.6                      | 8.3–13.8                      | 151.1–169.0                   |
| Over pool  | 613.5–631.8                    | 587.8–606.0                   | 743.1–759.1                   |

_Table 3. Observed xterm.js 5.3 delivery and restore timings by terminal mode._

These two trials per mode describe this host. They cannot establish a
regression threshold. The working-set sum across Electron processes ranged from
922,756 to 977,140 KiB at the before and after samples. Peaks between samples
remain unknown. The mounted WebGL context count was one at each recorded point,
including while the pool was saturated.

The trace includes DEC private mode 2026 markers to exercise the PTY/parser
path. xterm 5.3 does not support synchronized presentation semantics, so these
results do not claim that it suppresses intermediate redraws. The earlier soak
remains separate from these short automated comparisons.

## Scoped 5.5 checkpoint

The package checkpoint used scoped xterm.js 5.5 with Canvas as the fallback.
The DOM checkpoint below replaces Canvas and retains Unicode 11. Plug-ins must
import terminal types from `@xterm/xterm` and add-on types from
`@xterm/addon-*`. See the [4.0.0 migration note](migration-xterm-5.5.md).

On Linux, run `bun install --frozen-lockfile` and ensure the locked Electron
binary, Python 3 and Xvfb are available. Prepare the Electron entry at
`dist/app/e2e-entry.mjs`, then run the smoke check from the repository root.

```bash
bun run test:e2e:prepare
bun run test:e2e:runtime-smoke
```

The Linux fast lane runs the second command after `bun run test:e2e:fast`. The
script sets `RUN_E2E=1` and starts `test/runtime-smoke/addons.ts` under Xvfb
with a 115-second bound. It requests WebGL with a transparent background and
checks for DOM rows. It exercises fit, selection, search, link detection,
ligature registration, Unicode 11 and sixel storage under the application
policy. The pointer must appear over a URL and clear over plain text. The probe
never opens the URL. It uses React internals to find the mounted terminal and
the xterm add-on registry to check ligatures and image storage. It does not
establish font shaping, link activation safety or image resource limits.

On the separate 80 × 24 Canvas width probe, write `A`, select cyan with SGR 36,
write U+0600, reset styling with SGR 0 and request the cursor with DSR 6. With
Unicode 11 selected, 5.3 reported row 1, column 2 and 5.5 reported row 1,
column 3. Without the style boundary both reported column 2. Unpaced runs and
runs at 120 and 960 bytes per second agreed. See the
[recorded observation](https://github.com/leynos/velocetty/issues/319#issuecomment-8101070957)
and the
[capability matrix in #419](https://github.com/leynos/velocetty/pull/419) for
[issue 353](https://github.com/leynos/velocetty/issues/353).

On Linux with SwiftShader, the 12 by 4 trace retained the 5.3 cell hashes at
all four checkpoints. Screen height changed from 71 to 68 pixels at 161 pixels
wide. The scoped fixture therefore records separate picture hashes and still
uses the original cell assertions. An early run captured the previous frame
twice after the parser had reached the sentinel. Another observed a late fit
changing the grid. The harness now lets the initial fit settle, observes a
render event and saves discrepancies. Eight fresh launches per version passed
when alternating the matching Electron binaries and application entries. This
comparison cannot isolate the cause of the earlier stale frame.

After integration with the revised 5.3 driver, the page screenshot uses the
original pane's bounding box. On the same 5.5 runtime, this produces a 160 by
66 pixel crop. The previous locator capture was 161 by 68. The four new images
match the old images pixel for pixel within the smaller rectangle starting at
(1, 1). The new crop omits the outer edge, including the last pixel row, so it
cannot verify that edge. Only the alternate-screen checkpoint permits two
pictures. They differ solely in the 16 by 20 pixel cursor rectangle. Both
require the original cell signature.

## Built-in DOM fallback on scoped 5.5

After the package checkpoint, remove the Canvas add-on. Disposing WebGL
restores xterm's built-in DOM renderer. Retain the context cap, terminal
instance and parser across transitions. Transparent backgrounds use DOM. The
add-on smoke requests transparent WebGL, checks for DOM rows and retains the
sixel and ligature registration checks. It does not establish font shaping or
screen reader compatibility.

From the worktree root, create an expiring scratch task for the replay. Choose
a new task name for each run. The example derives the sidecar from the main
checkout, so it also works in a linked worktree.

```bash
(
  set -e
  common=$(git rev-parse --path-format=absolute --git-common-dir)
  scratch="$(dirname "$common").scratch"
  task=dom-fallback-01
  git scratch create evidence "$task" --root "$scratch" --purpose "Check DOM fallback"
  EVIDENCE="$scratch/evidence/$task"
  : "${EVIDENCE:?Set EVIDENCE to the scratch task directory}"
  test -f "$EVIDENCE/scratch.toml"
  xvfb-run -a bun test/replay/run.ts "$EVIDENCE/dom" trace dom
  xvfb-run -a bun test/replay/run.ts "$EVIDENCE/webgl" trace webgl
  xvfb-run -a bun test/replay/run.ts "$EVIDENCE/loss" loss webgl
  xvfb-run -a bun test/replay/run.ts "$EVIDENCE/hidden" hidden webgl
  xvfb-run -a bun test/replay/run.ts "$EVIDENCE/pool" over-pool webgl
)
```

On Linux Xvfb the original four parser signatures remained unchanged. The DOM
renderer has its own pixel hashes. Two independent repeat launches reproduced
them. SwiftShader retained the scoped 5.5 WebGL hashes. Three forced context
losses preserved the selection, cursor and scrollback through DOM fallback and
automatic WebGL retry. The hidden and over-pool probes recovered the final
sentinel. Hardware GPU, accessibility and native host coverage remain separate
qualification work.

The revised replay driver crops the DOM screen to 165 by 66 pixels. Each
checkpoint in three fresh launches matched the corresponding 167 by 68 image
from the earlier driver at offset (1, 1). The comparison covers the interior
and excludes the one-pixel border.

### Fira Code shaping in the 5.5 package

The ligature setting did **not** visibly join the tested operators on either
renderer. Registration alone missed this limitation. To repeat the comparison,
make Fira Code Regular 6.2 available to Fontconfig, then run these commands on
Linux. A process-local `FONTCONFIG_FILE` can expose the font without changing
desktop settings.

```bash
make build-fast
fc-match 'Fira Code'
env -u WAYLAND_DISPLAY xvfb-run -a -s '-screen 0 1920x1200x24' bun test/runtime-smoke/ligatures.ts
```

On 30 December 2026 the unpacked Electron 45.2.1 application at
`fc07af5fac82905c52c98b1247a2eea97de4e5c3` ran under WSL2, Xvfb and
SwiftShader. The SHA-256 of `resources/app.asar` was
`f400840f4b670b46ec9a0d1d05157ad89202dd49c23e50643ec757fa67e14748`. Each launch
used a fresh profile, Fira Code at 18 px and a hidden cursor. The probe checked
the buffer for `=> != === -> >= ==` and `abcdef gggg`, verified live WebGL
context counts and compared repeated screen captures. The plain row stayed
identical across each pair.

| Observed renderer | Changed pixels on toggling `disableLigatures` | Ligature add-on when enabled |
| ----------------- | --------------------------------------------: | ---------------------------- |
| DOM               | 24                                            | Loaded                       |
| WebGL             | 0                                             | Disposed on attachment       |

_Table 4. Fira Code operator changes in the packaged xterm.js 5.5 build._

In each launch, switching the OpenType contextual alternates feature (`calt`)
off and on in a separate Chromium text element changed 862 pixels. Chromium
reported `FiraCode-Regular` for this control and the DOM terminal sample.
Forcing `calt` off on the DOM operator spans changed **zero** pixels in either
configuration. Forcing it on changed 893 pixels with ligatures enabled and 896
with them disabled. The small toggle difference therefore does not demonstrate
shaping. Chromium cannot identify the canvas glyph font through the same
inspection. The WebGL comparison establishes only that the setting made no
visible difference to this sample on a software renderer.

The proposed follow-up for
[issue 320](https://github.com/leynos/velocetty/issues/320) enables contextual
alternates for joined DOM runs when requested, then repeats the pixel controls
with selection and cursor checks. Before claiming parity on WebGL, verify a
renderer-supported shaping path or agree on a documented DOM fallback for users
requesting ligatures. Neither change to renderer policy is part of this
measurement. It does not settle
[issue 507](https://github.com/leynos/velocetty/issues/507), which concerns the
Windows xterm.js 6 preview and Monaspace Xenon NF stylistic sets.

## Scoped 6.0 application checkpoint

Pin the [6.0 release](https://github.com/xtermjs/xterm.js/releases/tag/6.0.0)
and compatible add-ons through the lockfile. The snapshot generator cannot
parse the new distribution. Bundle the whole terminal family into the renderer
and regenerate the x64 and arm64 snapshots. Using a 5.5 executable with the new
entry can otherwise report misleading results.

The overview ruler uses an options object with a width of 20 pixels. The global
WebKit scrollbar rules still apply to native scrollbars. For xterm's custom
slider, Term passes the border colour through the normal, hover and active
theme options. Changing only the border colour updates all three.

The keyboard handler retains AltGraph handling. Unclaimed Alt+arrow keys emit
CSI 1;3 followed by D, A, C or B for left, up, right or down, including in
application cursor mode. A shortcut already accepted by the application
suppresses terminal input. The shipped macOS keymap was exercised in a test
harness. Native macOS routing remains unverified. In both 5.5 and 6.0 a focused
terminal consumed Ctrl+Alt+Left before the body listener received it.

The packaged Linux test reads all four arrows from the PTY in both modes. The
Linux keymap leaves Alt+arrow unbound. Ctrl+Shift+F opens search once without
writing to the shell. In a separate probe, the configured tab shortcuts
Ctrl+Alt+Left and Ctrl+Alt+Right sent CSI 1;7 D and CSI 1;7 C instead of
dispatching. Issue #473 tracks this pre-existing routing gap.

A vertical resize can clear a selection in 6.0. The shared guard from #463
tracks normal-buffer rows with markers during a synchronous fit or resize. It
leaves an existing selection untouched and restores a lost range only when its
position and text can be verified. It does not promise to recover ambiguous
reflow or alternate-screen selections. A mouse selection ending at the start of
a wrapped row can be restored at the preceding right edge. At a hard break,
that edge would omit the selected newline, so the guard skips restoration.

Proposed APIs remain enabled for existing add-ons. Cursor callbacks use the
rendered grid and public row and column counts. Detached grids are skipped. No
progress or clipboard control sequence provider is installed.

Run the previous trace commands. The DOM pictures and all semantic signatures
are unchanged. In WebGL the two pictures with a visible cursor differ only
inside that cell. The configured translucent cursor now appears darker over
black. Compare against pictures-6.0.json, retaining the 5.5 file for rollback.

Four more launches per backend under Xvfb preserved all cell signatures. The
160 by 66 WebGL crop matched the earlier image interior at offset (1, 1) at all
four checkpoints with the cursor visible. Other blink phases changed only the
cursor cell. DOM pictures were unchanged.

On Linux x64 under Xvfb, Electron 45.2.1 passed two launches per backend. The
packaged Bash probe resized from 55 × 16 to 68 × 17 and exited. Packaging used
staged native modules with npmRebuild disabled. The add-on probe checked
search, links and sixel. The zoom tests cover 75%, 100%, 125% and 200%.

The split-frame control exposed partial output. DOM and SwiftShader WebGL held
the synchronized picture through resize and tab restoration. Both also
recovered a missing terminator, including the 999 ms and 1,001 ms clock checks.
All 24 recap frames parsed at each of four rates per backend. The three cursor
response traces matched 5.5, including the earlier U+0600 difference from 5.3.

Keep this checkpoint in draft for real IME, physical GPU, plug-in and packaged
platform qualification. See issues #317, #322 and #340 for the remaining
comparisons. Use the DOM fallback checkpoint before this upgrade for rollback.

### Fira Code shaping in the 6.0 package

With xterm.js 6.0.0 and `@xterm/addon-ligatures` 0.10.0, the DOM renderer
joined the Fira Code operators when requested. WebGL still showed no
difference. The add-on sets `calt` on the terminal element during activation
and clears it on disposal. The application disposes it when WebGL attaches.

On 30 December 2026 the 6.0 probe repeated the
[5.5 comparison](#fira-code-shaping-in-the-55-package) with the unpacked
Electron 45.2.1 application at `fbd3bfa5ae8eadfd276f9e8ceebf74dc9e3ad0c7` on
WSL2 with Xvfb and SwiftShader. The SHA-256 of `resources/app.asar` was
`0efdfd6aa36cfd4506a07345edcb08edd1f4ba1346f0e0a7866d407212c0472b`. The
independent Chromium sample changed 862 pixels on every launch. The plain row
remained unchanged on both renderers.

The DOM toggle changed 896 pixels. With ligatures enabled the operator spans
matched forced `calt` on exactly and differed from forced off by 893 pixels.
With ligatures disabled they matched forced off exactly and differed from
forced on by 896 pixels. WebGL changed zero pixels across the toggle. The
software WebGL and canvas font limitations from the 5.5 comparison still apply.
These Linux results do not establish support for the Windows font features in
[issue 507](https://github.com/leynos/velocetty/issues/507).
