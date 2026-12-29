# Mixed-width reflow replay

The #348 replay checks CJK wide cells at the right margin, a combining mark and
explicit paragraphs. It compares both buffers across 12, 9, 16 and 12 columns
at six rows. It repeats the cycle with a separate divider drag for each buffer.

## Running the probe

Follow the [filmstrip setup](synchronized-filmstrip.md) for the display,
dependencies and supported combinations of renderer and xterm.js generation. Set
`APP` to the absolute packaged executable path and `OUT` to an existing
scratch evidence directory. Each invocation needs a fresh child directory.

```bash
xvfb-run -a bun test/replay/reflow.ts "$OUT/short" packaged "$APP" canvas 5.3
xvfb-run -a bun test/replay/reflow.ts "$OUT/stress" packaged "$APP" canvas 5.3 --stress
xvfb-run -a bun test/replay/reflow.ts "$OUT/control" packaged "$APP" canvas 5.3 --no-sentinel-control
```

For development runs, replace `packaged` and the executable with the built
entry and matching Electron binary. The launcher verifies the runtime
capabilities and requested renderer, then records the generation and archive or
renderer bundle digest. WebGL under SwiftShader provides software evidence
only. The launcher uses an isolated profile for each invocation.

WebGL reflow uses two context slots so that both visible panes can retain their
renderer. The synchronized filmstrip keeps its one-slot default. On xterm.js
5.3 under Xvfb, sharing one slot between the two panes caused the original pane
to fall back to Canvas after refocus. Its width alternated between 304.3125 and
304.984375 CSS pixels, repeatedly restarting the fit debounce. With two slots
the width settled and the pane retained WebGL. Treat that single-slot
observation separately from text reflow.

## Reading the evidence

`reflow.ansi` contains one fresh cycle of input. Follow the schedule in
`test/replay/reflow/run.ts` to replay the phases recorded in each sample.

- A `fresh` cycle starts from a reset terminal. It checks four widths on each
  buffer, then returns to the primary buffer for a ninth check.
- Stress mode runs ten fresh cycles with deterministic cuts inside escape
  sequences and UTF-8 characters. The runner verifies that the chunks reproduce
  the input bytes. During the final cycle, each buffer also undergoes nine
  further `retained` cycles of four widths without resets or writes. These 72
  checks expose cumulative changes that a fresh fixture could hide.
- The `splitter` phase checks each buffer at four widths while the divider is
  held. The `released` phase adds a settled check after each drag and a final
  check after returning from the alternate screen to the primary buffer.

The short run saves a screenshot for each of its 20 checkpoints. Stress mode
checks 173 checkpoints and saves screenshots on failure. The file name records
the zero-based cycle, phase and checkpoint. A count mismatch prevents a pass
and records the expected and observed totals in `report.json`. The stress run
includes 90 fresh checkpoints, 72 retained checkpoints on the final cycle and
11 divider and release checkpoints.

Run `bun test test/unit/reflow-*.test.ts` to check the order, widths and
cumulative write counts without Electron. The generated cell tests check both
absent and incorrectly sized continuations at varying columns.

`report.json` records the build, input digest, observed renderer and terminal
state. Compare each sample with the named expectations under
`test/replay/reflow/`. The original shell logs its initial size and subsequent
resize notifications in rows and columns without writing to the terminal. Only
the first shell owns the log, so the split shell cannot satisfy the size check.
Unexpected terminal writes fail the comparison.

The normal buffer must retain the logical paragraphs, including the final
`SENTINEL`. The selection remains `abc` through the normal resize cycle and
clears on the buffer switch. The alternate buffer must retain its physical
rows. Both buffers must preserve wide-cell continuations, cursor position and
scrollback according to the checkpoint. The unit tests demonstrate failures for
corrupted text, broken continuations and spurious output.

A split can change geometry before any drag. The probe refocuses the original
pane, waits for the fit to settle and records `beforeDrag`. Each drag checks
the requested width and the mounted fit add-on's proposal against the terminal
and PTY. After mouseup, the probe waits for quiet geometry and reads a fresh
proposal without moving the divider. It checks the restored 12 columns and
retained row count, then repeats the content and placement checks before
switching buffers. Each released sample includes the held and settled fits.
Earlier reports with 18 or 171 checkpoints covered only the held gesture.

The drag uses the production handler without calling the terminal resize method
directly. The Xvfb divider can have a zero-height hit target. The probe
dispatches synthetic mouse events and ignores unpressed pointer movement during
capture. Physical hit testing remains unqualified.

Each fit wait and PTY size wait has a ten-second limit. A failed PTY wait
records `pty-failed`, the expected size, last observed size, notification log,
terminal state and a screenshot. A comparison failure records `mismatch`. Other
drag failures preserve completed samples with status `splitter-failed`. The
driver attempts a diagnostic `splitter-failed.png` with a three-second limit.
Only a completed comparison records `pass`.

## Known final-line loss

The separate control omits the sentinel. Earlier Linux runs with GPU rendering
disabled reproduced the same loss on 5.3 Canvas, 5.5 Canvas and 6.0 DOM.
Narrowing an active wrapped final line from 12 to nine columns changed
`TAIL123456789` to `TAIL123459`. This predates the migration.

The control records expected and observed logical lines, screenshots and the
input digest. It succeeds only for that exact loss. Review a changed baseline
against the matching earlier revision before classifying a regression.

The [packaged control reports](evidence/issue-348/observations.json) include
the escaped UTF-8 replay, shared logical lines, application archive digests and
image hashes for seven Linux runs. The table groups byte-identical images. The
earlier captures clipped the final line because the locator used CSS
coordinates at 1.2× page zoom. These captures use the scaled screen edges on
the same 12 × 6 and 9 × 6 grids. Compare the final two rows. The original ends
with `TAIL12345678` and then `9`. The narrowed screen ends with `TAIL12345` and
then `9`. The missing characters are `678`. WebGL used SwiftShader.

| xterm.js and renderer           | 12 columns                                             | 9 columns                                              |
| ------------------------------- | ------------------------------------------------------ | ------------------------------------------------------ |
| 5.3 Canvas and WebGL            | [Original](evidence/issue-348/5.3-canvas-original.png) | [Narrowed](evidence/issue-348/5.3-canvas-narrowed.png) |
| 5.5 Canvas and WebGL, 6.0 WebGL | [Original](evidence/issue-348/5.5-canvas-original.png) | [Narrowed](evidence/issue-348/5.5-canvas-narrowed.png) |
| 5.5 and 6.0 DOM                 | [Original](evidence/issue-348/5.5-dom-original.png)    | [Narrowed](evidence/issue-348/5.5-dom-narrowed.png)    |
