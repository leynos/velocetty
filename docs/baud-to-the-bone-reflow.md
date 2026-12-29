# Mixed-width reflow replay

The #348 replay checks CJK wide cells at the right margin, a combining mark and
explicit paragraphs. It compares both buffers across 12, 9, 16 and 12 columns
at six rows. It then drags a splitter and checks the original terminal again.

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

`reflow.ansi` contains one cycle of input. Replay it with the resize schedule in
`test/replay/reflow.ts`. The short run checks ten checkpoints. Stress mode
repeats the nine buffer checks ten times with deterministic cuts inside escape
and UTF-8 sequences, then checks one splitter drag. The runner verifies that
the chunks reproduce the input bytes. Short runs save a screenshot per
checkpoint. Stress runs save a screenshot on comparison failure.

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

A split can change geometry before any drag. The probe waits for the fit to
settle, records `beforeDrag`, dispatches mouse events along the divider's axis
and requires another size change. It refocuses the original pane and checks its
PTY size, renderer and cursor at the sentinel. The Xvfb divider can have a
zero-height hit target, so these events exercise the production splitter
handler without qualifying physical pointer hit testing.

The fit waits before dragging and after refocusing each have a ten-second
limit. A splitter failure leaves the completed samples and PTY notifications in
`report.json` with status `splitter-failed`. The driver also attempts a
diagnostic `splitter-failed.png` with its own three-second limit. A failed fit
does not count as a completed reflow comparison.

## Known final-line loss

The separate control omits the sentinel. Earlier Linux runs with GPU rendering
disabled reproduced the same loss on 5.3 Canvas, 5.5 Canvas and 6.0 DOM.
Narrowing an active wrapped final line from 12 to nine columns changed
`TAIL123456789` to `TAIL123459`. This predates the migration.

The control records expected and observed logical lines, screenshots and the
input digest. It succeeds only for that exact loss. Review a changed baseline
against the matching earlier revision before classifying a regression.
