# Circle I indexed palette comparison

Use the [5.3 replay environment](baud-to-the-bone-baseline.md) and the same
isolated Electron entry point. Store each run in scratch.

```bash
for backend in canvas webgl; do
  xvfb-run -a bun test/replay/run.ts "$REPORT/$backend" palette "$backend"
  xvfb-run -a bun test/replay/run.ts "$REPORT/$backend-long" palette "$backend" stress
done
```

The short case draws five spaces with indexed background 42, bold indexed
background, inverse indexed foreground, default background and true colour. The
only writes during animation are OSC 4 with BEL and ST terminators. Stress
repeats the two updates twenty times. Compare RGB samples from the actual
screenshot, locating the grid from the fixed true-colour control. The expected
green (0, 215, 135) must become red (204, 34, 51) and blue (34, 85, 204). The
last two samples stay black and (16, 32, 48). A stale green frame must fail
even with matching cell data.

The one-context budget forces contention when two more tabs open. Check the
other pane with the original palette after its shell reaches the readiness
marker. Return to the first pane and confirm the final blue before resetting
the palette and defaults. The run retains the last screenshot at each named
step and a JSON record of all colour updates. Check the initial context count
in palette.json to identify fallback.
