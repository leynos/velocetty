# xterm.js 6 qualification

**Release decision on 26 December 2026 — hold.** The package upgrade is a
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

## Coverage and blockers

- #343 and #344 cover palette and delayed wrap. #345 exposed partial frames
  before 6.0. On 6.0 both DOM and WebGL held the synchronized image, and #350
  recovered from a missing terminator. This does not measure backlog.
- #346 exercises atlas pressure and #347 checks stationary lines. #348 found
  a tail discrepancy across versions. Preserve the input without an extra
  sentinel. #349 still needs repeatable over-cap recovery.
- #352 uses a synthetic recap. The #353 cursor responses expose a width
  difference beginning in 5.5 for U+0600 after a colour change. Resolve that
  policy before accepting the change. #354 and the four-pane #355 comparison
  remain prerequisites. No performance or correctness deviation is accepted.
- GPU-disabled Linux packages used staged native dependencies and Bash.
  The newly packaged #423 resized from 57 × 16 to 70 × 17 and exited. The #434
  package resized from 55 × 16 to 68 × 17 and exited. Clean installs, hardware
  acceleration, real input methods, plugin parity, other desktop systems and
  Arm hardware remain unqualified. Keep #317 and #340 open until comparable
  evidence is available.

A later 6.0 over-pool retry timed out waiting for the development renderer
before the first checkpoint. The packaged shell smoke does not clear this
failure. Repeat the probe before drawing conclusions about pool recovery.
