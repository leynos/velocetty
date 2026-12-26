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
guard into row seven and increase normal-buffer scrollback by one.

The input is pinned by SHA-256
`335bc3ca0272e37010bd351d6289e2bd51fca95d4510d39a86f6b7460787312f`. The
[oracle](../test/replay/scrolling-region/oracle.ts) derives the expected rows
by moving array entries; it does not parse escape sequences or read xterm state
to decide the answer. Named checkpoints pin every row, cursor position,
scrollback count and the moving red/bold cell. The unit test checks manually
worked rows for the boundary operations. Its negative control changes the
stationary `OUT7` guard and proves that the comparison rejects it.

The short run captures all 13 intermediate screens. It first measures text-row
positions from the setup screenshot, then hashes the interiors of fully visible
guard rows at the same positions after each region operation. The logical
terminal can be taller than the displayed screen after a test resize, so
clipped rows are checked through xterm cells and omitted from pixel crops.
Hiding the cursor during the fixture keeps it from altering guard pixels; the
cursor location remains part of the semantic assertion. The stress variant
repeats all 13 state checkpoints for 12 cycles and splits the input inside
escape sequences using seed `9600`. Its byte stream must remain identical.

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

Each `report.json` names the actual backend, package versions, input digest,
expected and observed state, per-checkpoint delivery digest and screenshot
hashes. The short case keeps one PNG per checkpoint. A mismatch preserves the
expected state, observed state and relevant PNG in the same scratch task. The
runner labels semantic or guard-picture mismatches as regressions and launch or
measurement errors as infrastructure failures.

## Comparison on the pinned Linux host

The short runs on Electron 45.2.1 and Xvfb passed all 13 checkpoints on both
Canvas and software WebGL with xterm 5.3.0 and 5.5.0. Actual backend selection
matched each request. Full-screen PNG hashes differed between versions at all
13 checkpoints: measured text-row stride changed from 21 to 20 pixels. The
stationary guard crops matched across versions at every checkpoint. Cell rows,
cursor, red/bold cell and scrollback also matched exactly.

All four 12-cycle stress runs passed their 13 checkpoints per cycle with the
same pinned byte stream. Each run selected the requested renderer. These runs
cover chunk boundaries within CSI sequences on both xterm versions.

The staged 6.0 build also passed the short and 12-cycle stress cases on WebGL
and DOM. Its WebGL short run matched 5.5 WebGL semantic state, guard crops and
full-screen pictures at all 13 checkpoints. That WebGL result remains
provisional until the committed #321 revision can start with software WebGL on
this host. The committed #321 DOM build passed the short and 12-cycle stress
cases with all 13 checkpoints per cycle and the actual DOM backend. It matched
5.5 Canvas semantic state; cross-renderer PNG hashes differed, so guard pixels
were checked for stability within each DOM run instead.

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
and produced an all-black setup picture. Allowing the renderer 1.5 seconds to
settle after probe installation made both the exact-head short and 12-cycle DOM
runs pass; the black setup is retained as an infrastructure failure.
