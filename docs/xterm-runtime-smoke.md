# Verify the Electron runtime before migrating xterm

Use the [5.3 replay baseline](baud-to-the-bone-baseline.md) for parser and
presentation comparisons. Keep that checkout available. The disposable fixture
below exercises xterm 6 independently of application integration. Run from the
worktree root after preparing the locked Electron installation.

```bash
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

Run two isolated trials per surface mode from the worktree root. Set `OUT` to a
new evidence directory in the Velocetty scratch sidecar, and make sure `icewm`
is available on `PATH`:

```bash
OUT=/path/to/velocetty.scratch/evidence/rapid-run
mkdir -p "$OUT"
for trial in 1 2; do
  for mode in visible hidden minimized over-pool; do
    destination="$OUT/$mode/$trial"
    mkdir -p "$destination"
    nice -n 15 python3 test/replay/bounded_xvfb.py 130 sh -ec \
      'icewm >/dev/null 2>&1 & exec bun --no-install test/runtime-smoke/rapid-cli.ts "$1" "$2"' \
      rapid "$destination" "$mode" > "$destination/run.log" 2>&1
  done
done
```

Each recovery trial captures its visible reference after preparing that surface
mode. It delivers the PTY bytes with only the writer acknowledgement, restores
the pane, and then waits for the parser callback. This keeps UI geometry and
parser completion separate from the presentation measurement. The JSON report
records parser text and cursor, cell state, exact PNG digest comparison, writer
acknowledgement and callback lag, frame intervals, restore timing, process
working sets, and mounted WebGL contexts. It also retains the reference and
observed PNG files for inspection.

On Ibara, eight short runs passed on xterm 5.3.0, node-pty 1.1.0, Electron
45.2.1 and Chromium 156.0.8078.75. Xvfb reported a 640 × 480 display at scale
1; the application viewport was 540 × 380 with device-pixel ratio 1.2. Each
mode passed its parser text, cursor, grid, cell-state and exact image checks
twice. The observed timing ranges, in milliseconds, were:

| Mode       | Delivery to parser | Restore to parser | Restore to presented frame |
| ---------- | -----------------: | ----------------: | -------------------------: |
| Visible    | 61.9–63.2          | —                 | —                          |
| Hidden tab | 90.5–149.2         | 64.4–123.0        | 754.2–822.1                |
| Minimized  | 33.6–34.0          | 7.9–8.3           | 165.4–168.0                |
| Over pool  | 610.4–702.4        | 584.8–651.4       | 753.7–810.5                |

These ranges describe two runs per mode on this host; they are not a variance
estimate or a regression threshold. The reports retain each PTY write callback
lag and animation-frame interval. The working-set sum across Electron processes
ranged from 910,488 to 966,600 KiB at the before/after samples; it is not a
sampled peak. The mounted WebGL context count was one at each recorded point,
including while the pool was saturated.

The trace includes DEC private mode 2026 markers to exercise the PTY/parser
path. xterm 5.3 does not support synchronized presentation semantics, so these
results do not claim that it suppresses intermediate redraws. The earlier soak
remains separate from these short automated comparisons.
