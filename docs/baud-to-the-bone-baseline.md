# Reproduce the xterm 5.3 baseline

Use a Linux x64 build of ad983919 with the replay harness in this change. The
CC0 synthetic-v1 fixture comes from
[baud-to-the-bone](https://github.com/leynos/baud-to-the-bone/pull/1) at
707cee0aaebaa6d6da379749b6dfd87963bb970d. Keep the raw bytes and manifest
together. No user transcript is involved.

## Run locally

Install the locked dependencies and build the Electron end-to-end entry with
native modules for Electron. Use Bash, Bun, Xvfb and the same fonts as the
reference host. The driver starts a disposable profile. Run only trusted local
fixtures in this unsandboxed test instance. Set `REPORT` to an absolute scratch
evidence directory and use a fresh subdirectory per run.

```bash
unset WAYLAND_DISPLAY
timeout 130 xvfb-run -a bun test/replay/run.ts "$REPORT/short"
timeout 800 xvfb-run -a bun test/replay/run.ts "$REPORT/long" --soak
```

The Linux fast Electron lane also runs the bounded pinned replay through
`test/e2e/baud-replay.e2e.test.ts`. Its evidence goes under the worktree's
`dist/tmp/root/test/baud-replay` directory. The long soak remains a separate
qualification command.

For offline verification on Linux, enable only loopback inside an isolated
network namespace. Playwright needs loopback to reach the local test process.

```bash
export REPORT
unshare -Urn sh -c 'ip link set lo up && ip -br a && timeout 130 xvfb-run -a bun test/replay/run.ts "$REPORT/offline"'
```

With a window manager such as IceWM on the test display, exercise recovery.
Xvfb alone cannot confirm minimization.

```bash
for mode in hidden minimized over-pool; do
  timeout 130 bun test/replay/run.ts "$REPORT/$mode" "$mode" || exit 1
done
```

## Read the evidence

A Bash child starts the Bun writer on a real pseudo-terminal (PTY). The fixture
specifies 74 timed chunks at four-millisecond intervals, including splits
within UTF-8 characters and control sequences. The short run pauses the clock
at four parser checkpoints and resumes with the interval from the previous
scheduled write. The chunk at offset 99 crosses the 100-byte barrier, so the
writer emits its two portions at the same scheduled time on either side of the
pause. Compare `schedule.requested` with `schedule.emitted` and the actual
xterm calls under `state.writes`. Reads can coalesce. Each cumulative prefix
must match its manifest digest.

The probe preserves the application's restore deadline. Each checkpoint
includes a bounded series of screenshot hashes during delivery and a settled
crop after two animation frames. A different initial crop triggers one more
capture. Either calibrated cursor image counts as a prompt first capture. The
independent cell fingerprint includes colour modes, attributes, widths, wraps,
cursor and scrollback. A negative control writes a changed cell into the real
terminal and pairs its new state with the preceding frame. The same comparison
must reject the changed cell alone against the old reference and the stale
frame alone against the new reference.

Completed checkpoints and their images are persisted as they pass. On an early
failure, `checkpoint-in-progress.json` records the current stage and available
state. Look for `failure.json` with the failed barrier and signatures,
`soak.json` with the completed cycles, and `report.json` after a successful
visible replay. Recovery writes one JSON report, eight sampled images and the
settled and reference images per mode. It restores after the writer finishes,
samples eight paint opportunities after the pane becomes active, then captures
settled output. The report records the first sampled current frame and settled
capture time separately. The driver compares this output with a foreground
replay at the fitted geometry. A horizontal split places two visible panes
under a one-context cap. Recovery closes the extra pane and includes the fit
debounce in the measured time.

## Revised-harness observations on 28 December 2026

Two ten-minute soak attempts stopped at the first cleanup checkpoint before
completing a cycle. In both attempts, the final cell fingerprint matched the
baseline while the retained screenshot still showed synchronized-redraw output
(SHA-256 `f86c9c2baf2067623074f4671771a82497e39aafece2cf3d8e9dda0e9943d903`).
The second attempt sampled 12 paint opportunities and retained the same image.
These are presentation failures, so neither attempt establishes a passing soak.
The original and retry evidence remain in the task scratch directories.

The first soak cycle repeated the reset already performed by probe
installation. The redundant reset was removed. A scaled-clock investigation
then passed nine complete cycles and the final visible replay. This short
investigation does not substitute for the required ten-minute run or prove the
reset caused the failures. A separate loopback-only replay in its own Xvfb
passed all four barriers and both negative controls. Continue to fail an exact
pixel mismatch after the bounded paint samples. Record any further long-run
failure as a presentation regression until its cause is established.

## Measurements on Ibara

The reference used Linux x64 under WSL2, Electron and electron-mksnapshot
45.2.1, Chromium 156.0.8078.75, node-pty 1.1.0 and xterm 5.3.0. Xvfb reported
640 × 480 pixels at scale one with a 540 × 380 content viewport. The Linux
bootstrap zoom of 1.2 produced a device pixel ratio of 1.2. The renderer
requested DejaVu Sans Mono at 14 pixels. Chromium resolved a representative
text sample to Bitstream Vera Sans. Match that fallback before comparing
pixels. The process used C.UTF-8, Electron reported en-US, and ANGLE used
SwiftShader. The replay launch explicitly sets `LANG`, `LC_ALL` and `LC_CTYPE`
to C.UTF-8. Each writer acknowledgement records the effective shell values. The
roadmap 2.2 diagnostics supplied WebGL counts, fallback reasons, frame and
input timing, and the 16 ms / 200 KiB batching limits.

Three consecutive loopback-only runs passed all checkpoints and both negative
controls. The final normal buffer wrapped BAUD-FINAL-6D2F84A1 across rows zero
and one of the 12 × 4 grid. The cursor returned to column zero on row two. The
table uses nearest-rank p95 values. Summed working sets can count shared pages
more than once.

| Run | xterm writes | Parser p95 (ms) | Frame p95 (ms) | Working set (MiB) |
| --- | -----------: | --------------: | -------------: | ----------------: |
| 1   | 16           | 4.8             | 16.8           | 668.6             |
| 2   | 16           | 6.1             | 33.3           | 665.8             |
| 3   | 17           | 7.6             | 33.3           | 668.9             |

The timed writer completed 367 cycles in 601.07 seconds, with all 1,468
checkpoints accepted. Median and p95 parser lag were 0.2 and 0.5 ms. Median and
p95 frame intervals were 16.7 and 16.8 ms, with a 200 ms maximum. Median
working set was 885 MiB. The final standalone replay and negative controls also
passed. This soak preceded the minimum of two in-flight screenshot samples and
the font probe used in the short runs. Host load varied during the experiment,
so these measurements establish reproducibility only.

Two recovery runs per mode matched their foreground state and screenshots.
Their restore times used a single post-parser screenshot. The new sampled
first-current-frame measurement is a different metric and needs a fresh paired
baseline before threshold comparisons.

| Scenario  | First restore (ms) | Second restore (ms) |
| --------- | -----------------: | ------------------: |
| Hidden    | 485                | 2060                |
| Minimized | 376                | 667                 |
| Over pool | 1510               | 1331                |

Both split runs recorded three pool evictions and one sampled live context.
After closing the extra pane, the main-process diagnostics still reported two
current contexts despite only one mounted terminal. The report flags this as
`telemetryMismatch`. Treat the counter disagreement as unresolved. Sampling can
miss transitions between frames.

The only calibrated pixel variation is the first alternate-screen checkpoint.
With timed input, 5.3 sometimes shows a cursor after the hide sequence. The
driver records both reference hashes explicitly. Of 367 cycles, 324 showed a
hidden cursor and 43 retained the cursor. Matching final cells cannot establish
atomic presentation or cursor visibility. The original four-block measurements
predate the timed writer and should be kept separate.

Block promotion on any other cell, cursor, prefix or settled picture mismatch,
missing sentinel, or excess live context. Investigate delayed first frames.
Repeat three times on the same idle host before acting on performance. Roll
back a candidate if median p95 lag, frame interval, restore time or working set
rises by more than 20% across paired runs. Keep the prior lockfile and build
available for a direct rerun. Hardware and packaged qualification remain
separate requirements under #322.
