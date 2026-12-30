# Indexed palette replay

Use the [synchronized probe environment](synchronized-filmstrip.md). Set
`REPORT` to the absolute path of a new scratch directory and `APP` to the
unpacked application executable. This example exercises xterm.js 5.3.

```bash
for backend in canvas webgl; do
  xvfb-run -a bun test/replay/run-palette.ts "$REPORT/$backend" packaged "$APP" "$backend" 5.3
  xvfb-run -a bun test/replay/run-palette.ts "$REPORT/$backend-long" packaged "$APP" "$backend" 5.3 --stress
done
```

Choose `5.5` for scoped Canvas or WebGL and the DOM fallback build. Choose
`6.0` for DOM or WebGL. The driver verifies the requested renderer and xterm
generation against the mounted terminal. It records the build digest, initial
context count, five cells, sampled colours and named checkpoints in
`palette.json`. The software WebGL run uses SwiftShader.

The Linux CI step “Run fast-lane E2E tests on Linux including indexed palette”
discovers `test/e2e/indexed-palette.e2e.test.ts` through
`bun run test:e2e:fast`. It runs the packaged xterm.js 5.3 Canvas and WebGL
short and stress replays under bounded Xvfb sessions. The Linux replay artefact
includes each `palette.json`, its poll readings and screenshots under
`indexed-palette/`, including partial evidence on failure. To run just these
cases on Linux, set `PALETTE_EXECUTABLE` to a packaged 5.3 executable or use
the default `dist/linux-unpacked/hyper`, then run the following command.

```bash
RUN_E2E=1 bun test test/e2e/indexed-palette.e2e.test.ts
```

For a standalone terminal replay, use `cat "$REPORT/canvas/standalone.ansi"` in
a disposable terminal. It resets palette entry 42, default colours, attributes
and cursor visibility on completion. The hashed `palette.ansi` contains only
the animation input. The driver performs its own cleanup. Each normal
checkpoint saves a JSON reading beside its image before checking the
true-colour control. A missing control leaves null pixels, the image hash, cell
state and capture time available even on the first reference frame.

The short case draws five spaces with indexed background 42, bold indexed
background, inverse indexed foreground, default background and true colour. The
only writes during animation are OSC 4 with BEL and ST terminators. Stress
repeats the two updates twenty times. The unit test pins both SHA-256 digests.
Replay `palette.ansi` to reproduce the image and palette updates. Use the
driver for the subsequent pane and reset checks.

The probe finds the horizontal grid origin from the fixed true-colour control
in the screenshot. For each capture, it multiplies the full mounted screen
width by the device pixel ratio, divides by the terminal column count and
rounds to the nearest device pixel. The reading records this independent
`cellWidth`. If the colour strip is truncated, the probe reports
`control-clipped` before sampling any cell centres. The first three samples
must change from green (0, 215, 135) to red (204, 34, 51) and blue (34, 85,
204). The last two must stay black and (16, 32, 48). A captured stale green
image must fail even when all cell indices, modes, attributes and text match.

With one WebGL slot, the second split must acquire WebGL. The Canvas and DOM
cases switch tabs instead. The other terminal must still show the original
green palette. When the first pane returns, check blue before another write,
then restore the palette and defaults and require the original image. Retain
the JSON, input and screenshots for each failure. Compare the same backend on
the preceding revision before classifying a regression. These checks cover cell
colours and redraws on Xvfb. Physical GPU behaviour remains unqualified.

## Restoration timing

The renderer can return before its pane has painted. After the renderer check,
the probe saves `restored-first.png` and every subsequent read without sending
terminal input. Before decoding, the driver saves the PNG and a JSON record
with the cells, hash, time and `pendingDecode` set to true. A completed reading
replaces this provisional record. The `restoration.samples` entries in
`palette.json` give the screenshot name, hash, cells, pixels and capture
completion time in milliseconds from the start of observation. Missing true
colour yields null pixels and a `missing-control` comparison. Changed cells and
changed colours have distinct comparisons. All other checkpoints still require
the control immediately.

Two consecutive identical screenshots must match the verified ST cells and
colours. As in the synchronized filmstrip, the first of that pair must arrive
within 1,000 ms and confirmation can finish later. `firstFrameCurrent` reports
the initial comparison. `stable` records whether the pair appeared, `delayed`
flags a successful pair starting after the first sample, and `stableFromMs`
gives its start time or null on failure. Only a stable result produces
`restored.png` and proceeds to the reset checkpoint. A permanently blank, stale
or unstable pane fails the run with the samples retained.

## Observed return on Canvas

On Linux Xvfb with xterm.js 5.3, one short Canvas run showed the
[expected blue cells and true-colour control](evidence/indexed-palette/before.png)
immediately before switching tabs. The
[first capture on return](evidence/indexed-palette/blank.png) was entirely
black at 414 × 246 pixels. That run stopped on the missing control. It did not
measure how long the blank lasted or establish its cause.

The [original report](evidence/indexed-palette/blank-report.json) retains the
5.3 Canvas build digest, input digest, cell readings before the switch and the
second pane's state. Only the local archive path has been removed. The archive
digest matches the package in the
[filmstrip checkout](https://github.com/leynos/velocetty/tree/c5703f8e9694002284418fd9dff76ad167bf4275).
The driver stopped with `Missing true-colour control` before saving the
restored cell state. The black image alone cannot establish whether the
underlying cells changed. The cause remains unclassified.

The [repeat run](evidence/indexed-palette/repeat.png) showed the expected
colours without further input. The first matching pair began at 353 ms. This
5.3 observation cannot establish a regression in 5.5 or 6.0.

In the first instrumented series across seven packaged configurations, all
fourteen short and stress runs matched the expected cells and colours on the
first return sample. Six needed another sample before the complete image was
stable. The first frames of the matching pairs arrived between 122 and 398 ms
after renderer detection. These are software-rendered observations on this host.

The [subsequent series](evidence/indexed-palette/runs.json) used explicit
terminal handles. Eight of its fourteen runs needed a third capture. Matching
pairs began between 120.07 and 484.95 ms. These are separate runs on the same
host. Each restoration reading now has a JSON file alongside its image. If a
subsequent capture throws, the final report marks the observation interrupted
and includes the readings already collected.
