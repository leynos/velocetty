# xterm.js 6 qualification

**Release decision on 29 December 2026 — hold.** The package upgrade is a
draft. The last scoped build before 6 is #423. Revert to #418 if the DOM
fallback itself is at fault. Keep the original 5.3 package for investigating
changes introduced at #418. These checkpoints are review branches.

## Linux evidence

The [runtime smoke](xterm-runtime-smoke.md) and
[replay baseline](baud-to-the-bone-baseline.md) describe the commands and
inputs. The short runs used the development entry on WSL2 Linux x64 with Xvfb,
DejaVu Sans Mono, Electron 45.2.1, Chromium 156.0.8078.75, node-pty 1.1.0 and
software WebGL via SwiftShader. The graphics adapter was virtual. Each launch
replayed the same pinned synthetic fixture through four writes. The first two
rows alternate the two builds using the scoped harness. Its dependency field
describes the harness. The selected application entry and version-specific
pixel oracle distinguish the builds.

| Build and backend | Launches | Writes | Frames | Callback p95 (ms) | Frame p95 (ms) | Working set p95 (MiB) | Contexts |
| ----------------- | -------: | -----: | -----: | ----------------: | -------------: | --------------------: | -------: |
| 5.3 WebGL #404    | 8        | 32     | 4657   | 3.9               | 16.8           | 883.81                | 1        |
| 5.5 WebGL #418    | 8        | 32     | 1845   | 4.3               | 33.2           | 888.51                | 1        |
| 5.5 WebGL #423    | 1        | 4      | 211    | 5.6               | 16.8           | 887.21                | 1        |
| 5.5 DOM #423      | 2        | 8      | 396    | 2.3               | 16.8           | 875.11                | 0        |
| 6.0 DOM #434      | 2        | 8      | 497    | 9.0               | 16.8           | 858.29                | 0        |
| 6.0 WebGL #434    | 2        | 8      | 365    | 6.4               | 16.8           | 871.69                | 1        |

_Table 1. Linux replay measurements by xterm.js build and renderer._

Use each report's last cumulative write and frame arrays once. Pool samples
within a row, sort and take the nearest rank at 95%. Sum process working sets
once per launch before computing the percentile. Shared pages may count twice.
The parser callback measures completion after submission. It excludes PTY
queueing. All 92 cell signatures matched the original. All 23 final states held
the sentinel in the normal buffer with zero scrollback and cursor (0, 2). No
first capture in this set needed a retry. Retain the earlier stale cleanup
frame in #319 as unresolved evidence.

The higher scoped frame interval and 6.0 DOM callback lag warrant
investigation. These pooled observations under load cannot decide the 20% limit
on the median of three paired idle-host p95 measurements. The separate
603-second 5.3 soak completed 259 cycles. On #423, hidden and over-pool
restores took 203 and 244 ms respectively in single runs. Three forced losses
retained selection, scrollback and cursor. Repeat restore and soak measurements
on every candidate. Keep #316 open regardless of synchronized updates.

### Historical cleanup mismatch on scoped 5.5

The first 5.5 cleanup capture and its retry showed the previous synchronized
redraw. The parser already reported `BAUD-FINAL-6` and `D2F84A1` in the normal
buffer. The three images were byte-identical. The original run did not record
an elapsed one-second wait after the final write.

| Historical 5.5 cleanup                                                   | Repeated 5.5 cleanup after one second                                     |
| ------------------------------------------------------------------------ | ------------------------------------------------------------------------- |
| ![Previous redraw with READY](evidence/issue-319/historical-cleanup.png) | ![Current BAUD-FINAL-6 sentinel](evidence/issue-319/repeated-cleanup.png) |

_Table 2. Historical and repeated cleanup frames on scoped xterm.js 5.5._

On 29 December, six launches each of 5.3 (`f0dedce1`) and 5.5 (`62b142ac`)
alternated under Xvfb. The first `.xterm-screen` locator captured 161 × 71
pixels on 5.3 and 161 × 68 on 5.5. The 5.5 redraw matched the historical PNG
byte for byte. All 12 first cleanup pictures showed the expected sentinel.
Repeating the capture after 1,114 to 1,145 ms with no new writes or geometry
changes yielded identical bytes within each pair.

This
[investigation](https://github.com/leynos/velocetty/pull/418#issuecomment-8172857482)
leaves the original failure unexplained. Preserve the settled-picture stop
condition in [the baseline](baud-to-the-bone-baseline.md) on any recurrence.
The evidence does not establish a version-specific regression.

## Coverage and blockers

- #343 and #344 cover palette and delayed wrap. #345 exposed partial frames
  before 6.0. On 6.0 both DOM and WebGL held the synchronized image, and #350
  recovered from a missing terminator. This does not measure backlog.
- #346 exercises atlas pressure and #347 checks stationary lines. #348 found
  the same loss of the final `678` without a sentinel across versions. Preserve
  that control from #448. The 6.0 DOM scrolling-region replay passed 12 cycles
  after allowing the initial paint to settle. The final #349 adapter still
  needs repeatable WebGL over-cap recovery.
- #352 uses a synthetic recap. The #353 cursor responses expose a width
  difference beginning in 5.5 for U+0600 after a colour change. Resolve that
  policy before accepting the change. #446 supplies the #354 graphics fixtures.
  No performance or correctness deviation is accepted.
- GPU-disabled Linux packages used staged native dependencies and Bash.
  The newly packaged #423 resized from 57 × 16 to 70 × 17 and exited. The #434
  package resized from 55 × 16 to 68 × 17 and exited. Clean installs, hardware
  acceleration, real input methods, plugin parity, other desktop systems and
  Arm hardware remain unqualified. Keep #317 and #340 open until comparable
  evidence is available.

A later 6.0 over-pool retry timed out waiting for the development renderer
before the first checkpoint. The packaged shell smoke does not clear this
failure. Repeat the probe before drawing conclusions about pool recovery.

## Four-pane runs on the nominated host

The first [packaged comparison](four-pane-comparison.md) covers four sequential
30-minute runs with software rendering. All four shells recovered on every
build. The 5.5 and 6.0 DOM input proxies were similar at p95 (69.7 and 69.4
ms). The 6.0 summed working set at p95 was 1049 MiB against 944 MiB on 5.5 DOM.
Peak bytes awaiting parser callbacks grew from 128752 to 333585. Investigate
this peak separately from the PTY backlog, which the harness cannot see. The
5.5 Canvas input tail also warrants investigation.

The 122 minimize and restore cycles extend #316 coverage. Keep the hold on #317
and #322. Variable host load, a single run per package, zero WebGL contexts and
the absence of a physical presentation clock prevent an idle-host or hardware
pass. The first missing checkpoint on the separate SwiftShader retry was
renderer startup. The four GPU-disabled runs did not reproduce a missing shell
sentinel.

### Repeat with dashboard captures

The
[corrected comparison](four-pane-comparison.md#repeat-with-corrected-crops-28-december-2026)
used four new 30-minute runs on Ibara with window crops adjusted for zoom. All
16 shells recovered after 120 minimize and restore cycles. The probe observed
the dashboard animation on 106, 99, 174 and 175 of 180 attempts for #405, #418,
PR #423 and PR #434 respectively. The first gap on #434 came at 80 seconds.
Pressing 3 yielded identical status crops after a two-frame wait of 608 ms,
longer than the 300 ms animation. The gap cannot establish input loss. See the
[first gaps](four-pane-comparison.md#reproduce-the-first-observation-gaps) for
the corresponding keys and timings on the other builds.

The observed p95 fell from 367 ms on #423 to 291 ms on #434. This statistic
excludes missing responses. Every reading used the fallback renderer and other
builds competed for CPU time. Keep the hold until the paired idle checks,
native target smokes and WebGL recovery tests are complete.

### Repeat with per-pane checks

The
[lower-load runs](four-pane-comparison.md#repeat-under-lower-starting-load-28-december-2026)
used Ibara with software rendering. Of 720 pane checks per package, 154, 184,
42 and 43 lacked complete evidence for PRs #405, #418, #423 and #434. All 16
shells recovered. On 6.0 the first missed dashboard observation occurred at
step 4 with key 2. See the
[first gaps](four-pane-comparison.md#first-missing-observation-in-each-lower-load-run)
for the input sequence and crop hashes.

The observed presentation p95 fell from 282 ms on 5.5 DOM to 266 ms on 6.0 DOM,
while viewport return p95 rose from 143 to 190 ms. The missing observations,
varying load and single trial per package preclude a pass. Repeat with paired
trials and verify input receipt before comparing the renderers. The release
remains on hold.

### First incomplete sample with retry captures

The revised runner on #450 now saves each attempt for the first incomplete
sample. In a 45-second diagnostic with the packaged 6.0 DOM build on Ibara,
sample 2 failed after two attempts. All 16 before and after images decoded. The
second attempt verified recap and Notcurses. Chafa lacked changing marker cells
and the dashboard had no complete progress raster. All four shells recovered.
This short run validates failure capture only. The longer trials above used the
earlier counter sampling and cannot establish compliance with the revised stall
check.

After the runner separated start-up from timed samples, the
[short repeats](four-pane-comparison.md#retained-dashboard-failure-on-28-december-2026)
completed five samples in 45 seconds and nine in 90 seconds. All four shells
recovered in both runs. These checks establish that the revised runner can
complete a short trial. Keep the release on hold until the 30-minute comparison
and paired idle trials have been repeated with that runner.
