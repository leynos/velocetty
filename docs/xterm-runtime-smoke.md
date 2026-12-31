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

With WebGL active the fixture enters DEC private mode 2026 and sends four
bursts. Each writes 32 successive digits at the origin followed by one letter
in the same write. The parser reported B, C, D and E in order. All four
intermediate images had zero pixels above the threshold versus A. Releasing the
update changed 100 pixels above the threshold; an independent rendering of E
had zero pixels above the threshold versus the released image. These are
sampled observations under SwiftShader. They leave hardware rendering and the
intervals between samples unverified. The frozen 5.3 trace remains unchanged.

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

_Table 1. Observed delivery and restore timings by terminal mode._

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

_Table 2. Fira Code operator changes in the packaged xterm.js 5.5 build._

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
