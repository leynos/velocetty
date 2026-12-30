# Reproduce the xterm 5.3 baseline

Use a Linux x64 build of ad983919 with the replay harness in this change. The
CC0 synthetic-v1 fixture comes from
[baud-to-the-bone](https://github.com/leynos/baud-to-the-bone/pull/1) at
707cee0aaebaa6d6da379749b6dfd87963bb970d. Keep the raw bytes and manifest
together. No user transcript is involved.

## Run locally

Install the locked dependencies and build the Electron end-to-end entry with
native modules for Electron. Use Python 3, Bash, Bun, Xvfb and the same fonts
as the reference host. The driver starts a disposable profile. Run only trusted
local fixtures in this unsandboxed test instance. Set `REPORT` to an absolute
scratch evidence directory and use a fresh subdirectory per run.

```bash
unset WAYLAND_DISPLAY
python3 test/replay/bounded_xvfb.py 130 bun test/replay/run.ts "$REPORT/short"
python3 test/replay/bounded_xvfb.py 800 bun test/replay/run.ts "$REPORT/long" --soak
```

The Linux fast Electron lane also runs the bounded pinned replay through
`test/e2e/baud-replay.e2e.test.ts`. Its evidence goes under the worktree's
`dist/tmp/root/test/baud-replay` directory. The fast lane also checks hidden
and over-pool recovery. The `minimized` mode is manual-only because the fast
lane has no window manager. Run the IceWM loop below to include it. Run the
ten-minute soak separately. The fast lane starts a private Xvfb display. The
Electron child uses `test/replay/fonts.conf` to request the recorded Vera
substitution even on systems with DejaVu installed. The private font list
excludes optional emoji fonts to preserve the recorded missing glyph. Install
both `fonts-dejavu-core` and `ttf-bitstream-vera` on Ubuntu. The driver saves
`visual-environment.json` before comparing pixels. A different display,
viewport, device pixel ratio, ANGLE backend or resolved sample font fails the
pinned run. Inspect the evidence before considering any recalibration.

For offline verification on Linux, enable only loopback inside an isolated
network namespace. Playwright needs loopback to reach the local test process.

```bash
export REPORT
export BUN_INSTALL_CACHE_DIR="$REPORT/empty-cache"
unshare -Urn sh -c '
  ip link set lo up && ip -br a &&
    python3 test/replay/bounded_xvfb.py 130 bun --no-install test/replay/run.ts "$REPORT/offline"
'
```

The disposable writer uses only Bun, built-in modules and the copied protocol
and schedule. It runs with auto-install disabled. The driver validates locale
metadata with its locked dependency in the worktree.

Use a 640 × 480, 24-bit display managed by IceWM for manual recovery runs. The
supervisor starts Xvfb and reaps the window manager and detached processes. It
returns status 124 on timeout.

```bash
for mode in hidden minimized over-pool; do
  python3 test/replay/bounded_xvfb.py 130 sh -ec '
    icewm >/dev/null 2>&1 &
    exec bun test/replay/run.ts "$1" "$2"
  ' replay "$REPORT/$mode" "$mode" || exit 1
done
```

## Read the evidence

The Bash loop disables output processing on the pseudo-terminal before every
request. Otherwise, a terminal mode change can add a carriage return before
each line feed. The driver checks the delivered bytes without normalizing line
endings.

A Bash child starts the Bun writer on a real pseudo-terminal (PTY). The fixture
specifies 74 timed chunks at four-millisecond intervals, including splits
within UTF-8 characters and control sequences. The short run pauses the clock
at four parser checkpoints and resumes with the interval from the previous
scheduled write. The chunk at offset 99 crosses the 100-byte barrier, so the
writer emits its two portions at the same scheduled time on either side of the
pause. Compare `schedule.requested` with `schedule.emitted` and the actual
xterm calls under `state.writes`. Reads can coalesce. Each cumulative prefix
must match its manifest digest. The writer must report non-decreasing send
times with intervals within 17 ms of the requested spacing. Relative to the
resumed fixture clock, each write may be at most 2 ms early for timer rounding
or 17 ms late for scheduler jitter. The deadline check rejects accumulated
drift even when each individual interval passes.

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
samples eight paint opportunities from the restore action while activation, fit
and parser completion proceed, then captures settled output. The first matching
capture gives an upper bound on the first current frame. If none matches,
`latency` is null even when the settled capture succeeds. `settledLatency`
always records the separate final capture. The driver compares this output with
a foreground replay at the fitted geometry. A horizontal split places two
visible panes under a one-context cap. Recovery closes the extra pane and
includes the fit debounce in the measured time.

The recovery evidence adapter writes the measured mode report before the
verdict checks delivery, pixels and context pressure. An invalid recovery thus
retains its observed report alongside the failed stage. Checkpoint state and
frame reads are separate from the command that delivers PTY bytes; the CLI
supplies the file operations and rendering paths used by those commands.

The driver creates the evidence directory before reading the fixture or
starting Electron. A missing or corrupt fixture, failed profile seed, or failed
Electron launch writes `failure.json` with the bounded error, mode and pinned
fixture metadata. No checkpoint file exists when the terminal pass never began.
If the evidence directory itself cannot be created or written, the filesystem
error still prevents a report.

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

Two fresh IceWM runs per mode matched foreground state and settled pixels on
Ibara with the above Xvfb settings, CPUs 24–31 and niceness 15. Each pair below
lists elapsed milliseconds from restore to the first matching sample and to the
settled capture. These replace the earlier post-parser timings. The ten-minute
results above predate this recovery measurement.

| Scenario  | First current, run 1 | First current, run 2 | Settled, run 1 | Settled, run 2 |
| --------- | -------------------: | -------------------: | -------------: | -------------: |
| Hidden    | 339                  | 388                  | 1312           | 1284           |
| Minimized | 167                  | 198                  | 991            | 1066           |
| Over pool | 684                  | 741                  | 1227           | 1436           |

Hidden and minimized runs matched on the first sample. The split runs captured
three and two earlier non-matching frames respectively. Both recorded three
evictions and one sampled live context. After closing the split, both runs
reported `telemetryMismatch`. Main-process counters can disagree with mounted
terminals. The
[pool qualification](https://github.com/leynos/velocetty/issues/349) covers
cleanup. The fast test permits exactly one stale, unowned registration after a
split closes if the report flags the discrepancy. It requires one mounted
context and rejects other mismatches. Sampling can miss transitions between
frames.

The only calibrated pixel variation is the first alternate-screen checkpoint.
With timed input, 5.3 sometimes shows a cursor after the hide sequence. The
driver records both reference hashes explicitly. Of 367 cycles, 324 showed a
hidden cursor and 43 retained the cursor. Matching final cells cannot establish
atomic presentation or cursor visibility. The original four-block measurements
predate the timed writer and should be kept separate.

Block promotion on any other cell, cursor, prefix or settled picture mismatch,
missing sentinel, or excess live context. Investigate delayed first frames.
Each checkpoint allows at most twelve captures. A delay means the first capture
missed both calibrated images. The fast lane checks the attempt count and delay
flag together and always requires a calibrated settled picture. Repeat three
times on the same idle host before acting on performance. Roll back a candidate
if median p95 lag, frame interval, restore time or working set rises by more
than 20% across paired runs. Keep the prior lockfile and build available for a
direct rerun. Hardware and packaged qualification remain separate requirements
under #322.

## Keep fault injection separate from delivery

The probe binds the original terminal writer before recording PTY deliveries.
After the final checkpoint, the control uses that original writer to overwrite
one cell. This write changes the terminal and leaves the delivered byte count
and parser latency samples unchanged. The second control compares the changed
buffer with the retained pre-write picture. Both controls must detect exactly
one mismatch.

The recovery sampler returns its measured series. A separate journal receives
individual counts and copies of the settled pairs so a failed read still leaves
partial evidence. The comparison uses the returned measurements. The journal
never supplies inputs to the verdict.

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
actual cursor, autowrap mode, line wrapping and every padded row in the
viewport and scrollback. Carriage return, cursor-left and erase each precede a
printable character so the next write exposes any pending wrap. The driver
stops at the first mismatching prefix to capture the failing state. The stress
command repeats the matrix 20 times. The driver writes to the mounted parser
directly and suspends application refits during each sequence. An early stress
probe allowed a refit between checkpoints, changing the scrollback by nine
rows. That invalidated the geometry of the comparison.

Both Canvas and software WebGL passed 640 trials each on xterm 5.3. The margin
cursor can be one column beyond the final cell. The pinned erase-to-end trace
records the behaviour of this release. Investigate differences on later
versions before changing the reference. On failure, retain difference.json and
difference.png with the build revision. Check difference-presentation.json
before interpreting the image. A failed two-frame wait leaves a bounded
screenshot attempt marked `unverified`. A missing status is also unverified.

### DOM fallback after the scoped migration

Use the [delayed-wrap setup](developers-guide.md#delayed-wrap) to build
xterm.js 6.0.0 from the migration in
[PR #434](https://github.com/leynos/velocetty/pull/434). Run from that worktree
with `SCRIPT` set to the absolute path of the 5.3 replay script and `REPORT`
set to a new scratch evidence directory.

```bash
LIBGL_ALWAYS_SOFTWARE=1 xvfb-run -a bun "$SCRIPT" "$REPORT" border dom
```

The DOM mode disables GPU acceleration and WebGL and checks for mounted xterm
rows. All 32 short trials passed on Linux Xvfb with #434. Requesting a
different renderer now fails if the observed backend does not match.
