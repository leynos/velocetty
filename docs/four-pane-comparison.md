# Four-pane packaged comparison

Run this test only with a disposable local profile and reviewed fixtures. The
runner starts Bash and records the visible terminal text and screenshots. Do
not use a real working session. Evidence belongs in an expiring scratch task.
Keep all compiled binaries in their respective worktrees.

## Reproduce on Linux

Use the pinned recap generator from #422 and the graphics fixtures and build
recipes from #354. Set `RECAP` and `GRAPHICS` to their absolute worktree paths,
`DATA` to the `Notcurses` data directory and `BAUD_DIR` to a fresh directory
inside the evidence task. Run the following once to prepare the scripts. Keep
these variables exported for the Electron process. Ensure Bun is on the path.

```bash
mkdir "$BAUD_DIR"
cat >"$BAUD_DIR/recap.ts" <<EOF_RECAP
import {recap} from "$RECAP/test/replay/recap/frames.ts"
const frames = recap()
for (let i = 0; ; i++) {
  const frame = frames[i % frames.length]
  process.stdout.write(frame.start + frame.end)
  await Bun.sleep(66)
}
EOF_RECAP
cat >"$BAUD_DIR/recap.sh" <<'EOF_REPLAY'
exec bun "$BAUD_DIR/recap.ts"
EOF_REPLAY
cat >"$BAUD_DIR/notcurses.sh" <<'EOF_BOX'
export TERM=xterm-256color LD_LIBRARY_PATH="$GRAPHICS/target/notcurses"
while "$LD_LIBRARY_PATH/notcurses-demo" -k -c -d 6 -p "$DATA" b; do sleep 0.2; done
EOF_BOX
cat >"$BAUD_DIR/chafa.sh" <<'EOF_ZOOM'
exec bun "$GRAPHICS/test/replay/graphics/play.ts" chafa --duration=1900
EOF_ZOOM
cat >"$BAUD_DIR/dashboard.sh" <<'EOF_DASH'
exec "$GRAPHICS/target/external-tachyonfx/release/effect-registry"
EOF_DASH
```

Use a dedicated Xvfb display at 1920×1440, 24-bit colour, with IceWM running.
Set `PACKAGE` to the unpacked executable and `OUT` to a new evidence path. Use
the same runner for each package. Allow startup and recovery time beyond the
1800 seconds. Run the four packages sequentially.

```bash
export LIBGL_ALWAYS_SOFTWARE=1
bun test/replay/four-pane/run.ts "$PACKAGE" "$OUT" gpu-off 1800
```

Substitute 0 seconds for a bounded sentinel smoke, or use `swiftshader` for
software WebGL. The harness disables the Chromium sandbox for this isolated
test. It uses a private React fibre to locate each xterm instance. A missing
instance invalidates the run.

## How to read the recordings

The startup checks send a distinct sentinel through each PTY, open three more
tabs and check the original four buffers on return. The runner then launches
the recap, Chafa, `Ratatui` and `Notcurses`. The dashboard receives 1, 2 and 3
in rotation at ten-second intervals. Every sixth sample rotates focus, drags
the divider, alternates zoom and background settings, minimizes and restores
the window and replaces a split in an auxiliary tab. Late samples retain their
actual elapsed times. They can bunch up after a stall.

Compare the independent pane crops and buffer lines at each minute. A hash
identifies a capture, and cannot establish that a moving image is correct.
Check for early shell prompts, empty crops, lost writes, frozen workloads and
unexpected renderer changes. The recovery phase quits the dashboard, interrupts
each job and sends four fresh shell sentinels. Inspect the `recovered` array
even when the harness completed.

The input timer ends after two animation frames. It includes automation
overhead and cannot establish physical presentation time. Restore ends when the
first pane is back on screen. Parser latency runs from xterm submission to
callback. Pending bytes exclude the kernel PTY and IPC queues. Frame intervals
include window transitions. Per-process working sets can double count shared
pages. Heap readings cover the main process. Sampled context counts can miss
transient peaks. These limitations apply to every build.

## Packaged results, 26–27 December 2026

**Hold release.** The nominated WSL2 Linux x64 host had 32 logical CPUs. All
four staged Electron 45.2.1 packages used software rendering with GPU
acceleration disabled. The build labels below refer to the terminal version and
fallback, with #405 supplying the original 5.3 package. The application window
was 1640×1220. Each run used the same scripts above with the box demo from
`Notcurses`, the synthetic recap, Chafa zoom and the interactive `TachyonFX`
effect registry. The box demo avoids the greater load of the full demo
sequence. An earlier small-window control exited before rendering because
`Notcurses` requires at least 76 columns and 24 rows.

Times are milliseconds except for the duration column. Each input and restore
cell gives p50 / p95 / p99 using nearest rank. The frame column is the median
of interval p95s. Load gives the median and maximum one-minute host load. The
first three launches started on 26 December, the last on 27 December.

| Package         | Start UTC | Seconds | Load        | Samples | Input                  | Frame | Restores | Restore            |
| --------------- | --------- | ------- | ----------- | ------- | ---------------------- | ----- | -------- | ------------------ |
| 5.3 Canvas #405 | 21:17     | 1807.8  | 31.8 / 64.7 | 169     | 39.7 / 1124.7 / 1948.6 | 433.4 | 29       | 1447 / 4464 / 6066 |
| 5.5 Canvas #418 | 23:11     | 1818.1  | 26.8 / 36.2 | 181     | 37.0 / 1752.8 / 2379.5 | 366.7 | 31       | 1429 / 4134 / 6558 |
| 5.5 DOM #423    | 23:45     | 1805.8  | 21.4 / 37.5 | 181     | 35.8 / 69.7 / 113.8    | 33.3  | 31       | 98 / 281 / 381     |
| 6.0 DOM #434    | 00:22     | 1803.7  | 17.2 / 33.7 | 181     | 35.9 / 69.4 / 103.7    | 33.3  | 31       | 99 / 144 / 270     |

Parser figures are median non-empty interval p95s in milliseconds, in recap,
`Notcurses`, Chafa and dashboard order. Peak pending bytes are the largest
single-pane high-water mark. Memory figures are p95 in MiB.

| Package | Parser                     | Pending bytes | Summed working set | Main heap |
| ------- | -------------------------- | ------------- | ------------------ | --------- |
| #405    | 16.6 / 17.6 / 427.7 / 15.4 | 551028        | 1208.6             | 24.6      |
| #418    | 12.5 / 13.7 / 58.1 / 12.2  | 556773        | 1209.9             | 24.4      |
| #423    | 1.0 / 2.2 / 1.9 / 0.9      | 128752        | 944.3              | 24.7      |
| #434    | 1.2 / 2.1 / 1.6 / 1.0      | 333585        | 1049.1             | 23.8      |

All 122 transitions changed the divider value and confirmed minimization. All
16 recovery sentinels returned. The observed fallback stayed constant within
each run with zero live WebGL contexts. All 488 periodic pane crops matched
their stored SHA-256 digests and had more than two colours. This rules out flat
captures but leaves exact moving-image parity unverified. There was no lost
sentinel or excess context to identify a first bad checkpoint. Reproduce the
startup and return checks with the zero-second command. Use 70 seconds for two
scheduled transitions on a responsive host.

The queue waited for one-minute load below 20 before each launch. Other builds
and short GUI tests overlapped the first run. Disk pressure and CPU load varied
during all four runs. The worst sample delays were 139.9, 36.2, 2.2 and under
0.01 seconds respectively. The 5.5 Canvas input tail and 6.0 DOM pending-byte
peak warrant repeat measurements. Apply the
[20% rule](baud-to-the-bone-baseline.md) only to three paired idle runs. Retain
the separate 603-second 5.3 soak. A 6.0 SwiftShader launch stalled before the
first checkpoint. Keep #423 as the rollback for 6.0 and #418 for the DOM
change. Hardware WebGL, the full `Notcurses` sequence, native Windows and macOS
packages and Arm targets remain unqualified.
