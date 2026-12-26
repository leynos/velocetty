# Reproduce the xterm 5.3 baseline

Use a Linux x64 build of ad983919 with the replay harness in this change. The
CC0 synthetic-v1 fixture comes from
[baud-to-the-bone](https://github.com/leynos/baud-to-the-bone/pull/1) at
707cee0aaebaa6d6da379749b6dfd87963bb970d. Keep the raw bytes and manifest
together. No user transcript is involved.

## Run locally

Install the locked dependencies and build the Electron E2E entry with native
modules for Electron. Use DejaVu Sans Mono at 14 pixels, Bash, a C.UTF-8
locale, Xvfb and software WebGL. The harness sets the scale to one and starts a
disposable profile. Run only trusted local fixtures in this unsandboxed test
instance. After preparing the build, replay needs no network downloads. Set
REPORT to an absolute scratch evidence directory.

```bash
timeout 130 xvfb-run -a bun test/replay/run.ts "$REPORT/short"
timeout 800 xvfb-run -a bun test/replay/run.ts "$REPORT/long" --soak
```

On a display with a window manager, run the following qualification cases. Xvfb
alone cannot confirm minimization.

```bash
for mode in hidden minimized over-pool; do
  timeout 130 bun test/replay/run.ts "$REPORT/restore" "$mode" || exit 1
done
```

The short run requests four byte ranges. A shell writes them to a real PTY. The
report records xterm writes separately because reads can coalesce. Each
cumulative prefix must match its manifest digest before comparison. The parser
callback measures completion. Two animation frames precede capture. A different
first picture triggers one more capture and preserves the first image. Only the
latest pictures per checkpoint are retained.

## Interpret the results

The reference used Electron and electron-mksnapshot 45.2.1, Chromium
156.0.8078.75, node-pty 1.1.0 and xterm 5.3.0 on Linux under WSL2. Three short
runs produced identical screenshots. At 12 columns by four rows, the final
normal buffer wrapped BAUD-FINAL-6D2F84A1 across rows zero and one and the
cursor returned to column zero on row two. A restored tab can resize to 30
columns and put the cursor on row one. The live context count was one before
and after each restore.

| Scenario  | First restore (ms) | Second restore (ms) |
| --------- | -----------------: | ------------------: |
| Hidden    | 1190               | 2753                |
| Minimized | 143                | 89                  |
| Over pool | 1437               | 566                 |

The exploratory 600.43-second run recorded 310 cycles. Median and p95 callback
lag were 0.3 and 1.1 ms. Frame intervals were 16.7 and 33.3 ms. Summed Electron
working sets ranged from 854 to 889 MiB and can count shared pages more than
once. Host contention produced a 4133 ms frame interval. Seventeen first
checkpoints showed the cursor in a different row despite matching cells in a
subsequent reproduction. The exploratory driver also failed to clear delivery
history after the timed interval. The revised driver clears history and allows
reset to paint before input.

The revised run completed 259 cycles in 603.15 seconds. All 1,036 checkpoints
matched on the first capture. Median and p95 callback lag were 0.3 and 1.3 ms.
Median and p95 frame intervals were 16.7 and 33.3 ms. Summed working sets
ranged from 676 to 888 MiB.

Treat 5.3 as a comparison point. It lacks native synchronized output. Matching
final cells cannot establish atomic presentation or cursor visibility. Compare
screenshots only on the pinned display stack.

Block promotion on any cell, cursor, prefix or settled picture mismatch,
missing sentinel, or excess live context. Investigate delayed first frames.
Repeat three times on the same idle host before acting on performance. Roll
back a candidate if median p95 lag, frame interval, restore time or working set
rises by more than 20% across paired runs. Keep the prior lockfile and build
available for a direct rerun. Hardware and packaged qualification remain
separate requirements under #322.

## Circle II delayed wrap

Run each backend under Xvfb with the same build and dependencies as above.

```bash
for backend in canvas webgl; do
  xvfb-run -a bun test/replay/run.ts "$REPORT/$backend" border "$backend"
  xvfb-run -a bun test/replay/run.ts "$REPORT/$backend-long" border "$backend" stress
done
```

Each pass covers 32 combinations of geometry, scrolling region, autowrap and
next action. The report pins the margin and subsequent input with expected and
actual cursor, wrap flag, scrollback, marker and guard rows. The stress command
repeats the matrix 20 times. The driver writes to the mounted parser directly
and suspends application refits only between the two writes. An early stress
probe allowed a refit between checkpoints, changing the scrollback by nine
rows. That invalidated the geometry of the comparison.

Both Canvas and software WebGL passed 640 trials each on xterm 5.3. The margin
cursor can be one column beyond the final cell. The pinned erase-to-end trace
records the behaviour of this release. Investigate differences on later
versions before changing the reference. On failure, retain difference.json and
difference.png with the build revision.

### DOM fallback after the scoped migration

Run the probe from the staged xterm 6 checkout, using the absolute path to this
branch's replay script. Set `REPORT` to a new scratch evidence directory.

```bash
LIBGL_ALWAYS_SOFTWARE=1 xvfb-run -a bun "$SCRIPT" "$REPORT" border dom
```

The DOM mode disables GPU acceleration and WebGL and checks for mounted xterm
rows. All 32 short trials passed on Linux Xvfb with #434. Requesting a
different renderer now fails if the observed backend does not match.
