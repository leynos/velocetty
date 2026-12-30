# Reproduce the scrolling-region comparison

Issue [#347](https://github.com/leynos/velocetty/issues/347) adds a focused
real-Electron replay on top of the
[pinned replay baseline](baud-to-the-bone-baseline.md). It compares xterm 5.3
with the scoped 5.5 package build from
[#319](https://github.com/leynos/velocetty/issues/319) and the 6.0 build from
[#321](https://github.com/leynos/velocetty/issues/321). Every build uses the
same test entry point and a disposable Bash PTY. Candidate builds are read from
`BAUD_APP_ROOT`; the comparison never edits them.

## Fixture and independent expectation

The 12-column, eight-row short case starts with distinct numbered rows and two
guard rows. It alternates the `2;7` and `3;5` DECSTBM regions, toggles origin
mode, and exercises IND, RI, IL, DL, explicit scroll-up and scroll-down. It
writes a DEC special-graphics line, restores ASCII and the full region, then
scrolls the full screen once. The last operation must move the former bottom
guard into row seven and leave exactly one stored line, `TOP`, in normal-buffer
scrollback.

The input is pinned by SHA-256
`335bc3ca0272e37010bd351d6289e2bd51fca95d4510d39a86f6b7460787312f`. The
[oracle](../test/replay/scrolling-region/oracle.ts) derives the expected rows
by moving array entries; it does not parse escape sequences or read xterm state
to decide the answer. Named checkpoints pin every row, cursor position,
scrollback contents and both red bold digits. We check visible cells for colour
values, colour modes and styles, including the unstyled blanks. The unit tests
check manually worked rows and deliberately change the stationary `OUT7` guard.
A separate negative control changes a pixel on the bottom guard's last scanline
while keeping the terminal state correct.

Both modes capture all 13 intermediate screens per cycle. The harness converts
CSS bounds to device pixels using the measured zoom and divides one PNG into
eight complete row bands. The setup image supplies an independent stride
estimate from the text. A clipped grid fails measurement. Each region setup
establishes its own reference hashes for all guard bands. The cursor is hidden
to avoid changing guard pixels, but its location is still checked.

The stress variant repeats all 13 state checkpoints for 12 cycles and splits
input inside escape sequences using seed `9600`. Its byte stream must remain
identical. Run `bun run test:scrolling-region` for the display-independent
checks. The generated cases compare the packaged xterm parser with an array
model for 200 random region and operation sequences at seed `9600`. Override
the count with `FAST_CHECK_NUM_RUNS`. Every step checks guards independently of
the expected row order.

## Run locally

Build the development Electron target and its native PTY module in each
checkout. Use the pinned DejaVu Sans Mono font at 14 pixels, Bash, C.UTF-8,
Xvfb and software WebGL. Keep output in an expiring repository scratch task;
`REPORT` below names that task's absolute path. Run the 5.3 commands from the
worktree containing this change. Run the 5.5 commands from that same worktree,
pointing `BAUD_APP_ROOT` at the prebuilt #319 worktree. Point the 6.0 commands
at the prebuilt #321 worktree. Each candidate's `dist/app/e2e-entry.mjs` and
`node_modules/electron/dist/electron` must belong to the same build.

```bash
timeout 180 xvfb-run -a bun test/replay/scrolling-region/run.ts "$REPORT/5.3-webgl"
timeout 180 xvfb-run -a bun test/replay/scrolling-region/run.ts "$REPORT/5.3-canvas" --canvas
timeout 600 xvfb-run -a bun test/replay/scrolling-region/run.ts "$REPORT/5.3-webgl-stress" --stress
timeout 600 xvfb-run -a bun test/replay/scrolling-region/run.ts "$REPORT/5.3-canvas-stress" --canvas --stress
CANDIDATE=/path/to/issue-319-scope-xterm-packages
BAUD_APP_ROOT="$CANDIDATE" \
  timeout 180 xvfb-run -a bun test/replay/scrolling-region/run.ts "$REPORT/5.5-webgl"
BAUD_APP_ROOT="$CANDIDATE" \
  timeout 180 xvfb-run -a bun test/replay/scrolling-region/run.ts "$REPORT/5.5-canvas" --canvas
BAUD_APP_ROOT="$CANDIDATE" \
  timeout 600 xvfb-run -a bun test/replay/scrolling-region/run.ts "$REPORT/5.5-webgl-stress" --stress
BAUD_APP_ROOT="$CANDIDATE" \
  timeout 600 xvfb-run -a bun test/replay/scrolling-region/run.ts "$REPORT/5.5-canvas-stress" --canvas --stress
CANDIDATE=/path/to/issue-321-xterm-six
BAUD_APP_ROOT="$CANDIDATE" \
  timeout 180 xvfb-run -a bun test/replay/scrolling-region/run.ts "$REPORT/6.0-webgl"
BAUD_APP_ROOT="$CANDIDATE" \
  timeout 180 xvfb-run -a bun test/replay/scrolling-region/run.ts "$REPORT/6.0-dom" --dom
BAUD_APP_ROOT="$CANDIDATE" \
  timeout 600 xvfb-run -a bun test/replay/scrolling-region/run.ts "$REPORT/6.0-webgl-stress" --stress
BAUD_APP_ROOT="$CANDIDATE" \
  timeout 600 xvfb-run -a bun test/replay/scrolling-region/run.ts "$REPORT/6.0-dom-stress" --dom --stress
```

A completed run writes `report.json` with the actual backend, package versions,
input digest, expected and observed state, per-checkpoint delivery digest and
screenshot hashes. Each `short` or `cycle-NN` directory also contains
`observations.json`, which records the build and all samples through the last
attempted observation. Earlier cycles and checkpoints remain inspectable if a
later comparison fails. Both modes retain each available PNG under its
checkpoint name.

The harness compares terminal state and guard pixels independently. If image
capture fails, the checkpoint retains the expected and observed terminal state,
with `visual` set to null. A failure to measure an existing PNG retains that
PNG too. If the terminal snapshot fails, `actual` is null and the runner still
compares available guard pixels. The sample lists any read or measurement
errors in `observationErrors`.

A missing measurement alone produces `infrastructure_failure` in
`failure.json`. An independent discrepancy, such as corrupt scrollback
alongside a blank PNG, produces `unclassified_mismatch`. Inspect
`mismatch.json` in the cycle directory for the differences, available
observations and any simultaneous errors. Both failure files include the known
build and renderer. Repeat the same input, renderer and chunk schedule on the
preceding revision. Record a shared failure as pre-existing and identify a
regression only when the matching control passes. Keep unmatched renderer
comparisons unclassified.

## Comparison on the pinned Linux host

On Electron 45.2.1 and Xvfb the committed 5.3.0 and 5.5.0 builds passed the
short and 12-cycle stress cases on Canvas and software WebGL. The committed
6.0.0 build passed both cases on DOM and software WebGL. Each run selected the
requested backend. The observed text stride changed from 21 device pixels on
5.3 to 20 on 5.5 and 6.0. Compare stationary pixels against each renderer's own
setup because the geometry and rasterization can differ.

The original short runs omitted clipped guard rows. At 1.2 zoom the 5.3 Canvas
setup now covers 120 by 168 device pixels. Its previous 101 by 141 picture
omitted the bottom guard. The 5.5 and 6.0 captures measure 120 by 160 pixels,
except for the 121 by 160 DOM capture.

All 12 runs passed again with zoom-aware capture. Across the six short runs and
six stress runs, all 1,014 checkpoints matched the previous reports on every
nonvisual field, including the delivered byte digest. Independently decoding
all 1,014 short and stress images confirmed that all 2,808 expected guard bands
matched their setup hashes, including the segmented checkpoints.

The results qualify parser state and the pixels sampled on this Xvfb display.
They do not establish physical GPU behaviour, hardware timing or atomic
presentation on other desktops. The
[5.3 baseline](baud-to-the-bone-baseline.md) and
[hardware task](https://github.com/leynos/velocetty/issues/322) retain those
separate limits.

For a Canvas startup control on a Linux host where SwiftShader blocks the
renderer before mount, set
`ELECTRON_IS_DEV=0 LIBGL_ALWAYS_SOFTWARE=1 BAUD_DISABLE_GPU=1` and run under
Xvfb. This selects `--disable-gpu` and X11 instead of
`--use-angle=swiftshader`; the report still checks the actual backend. The
refactored runner passed all 13 Canvas checkpoints on 5.3 and 5.5 with this
setting. The first committed #321 DOM run mounted before its initial text paint
and produced an all-black setup picture. The harness now waits up to ten
seconds for a PTY marker to appear in the terminal buffer and for at least four
scanlines of ink in the screenshot. It resets the terminal and delivery log
before submitting the fixture. A timeout retains the last available readiness
picture for triage.
