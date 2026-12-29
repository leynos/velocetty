# Abandoned synchronized updates

Use the [filmstrip environment](synchronized-filmstrip.md) with xterm 6.0.0. Set
`APP` to the absolute path of the packaged Electron executable and `OUT` to a
new directory name in an expiring scratch task. The launcher verifies the
loaded artefact, xterm generation and actual backend. Each picture records the
active renderer again after any tab switch.

```bash
unset WAYLAND_DISPLAY
xvfb-run -a bun test/replay/abandoned-update.ts "$OUT" packaged "$APP" dom 6.0
```

Repeat with `webgl` and a fresh destination. Append `--stress` for ten rounds.
The short case runs one round. Each round performs four trials, crossing a
visible or hidden pane with a missing or late DEC 2026 terminator. The harness
writes to the mounted xterm parser while the pane's shell process stays alive.
The real-time trials wait 1.8 seconds before restoration and another 700 ms
before sampling. The renderer records the time of the first buffered refresh.

Each trial saves the exact input chunks, expected and observed modes, parser
lines, screenshots and hashes. At the recovered checkpoint the image must
differ from BEFORE and match an explicit RECOVER repaint. Only the late case
then sends the missing terminator. A new synchronized NEXT update must both
enter and leave synchronized mode and match its own reference repaint. The
negative controls in `test/unit/recovery-policy.test.ts` inject a stale
picture, incorrect text and incorrect mode transitions.

The controlled clock starts from the first buffered refresh in xterm 6.0.0's
render service. DEC mode 2026 must remain set at 999 ms and clear at 1,001 ms.
The probe then ends a frame early and holds the next across the cancelled
frame's deadline to catch a stale timer. It checks no unrelated modes. The
clock runs once per invocation and records results in `boundary.json`.

In a separate application the active shell exits after emitting an unclosed
update. The sibling tab must accept and present a synchronized SURVIVOR frame.
The output directory with the `-exit` suffix records the surviving pane and its
reference screenshot. The test makes no claim about whether the exiting pane
paints before it closes.

Use `bun test --isolate test/unit/recovery-policy.test.ts` for the timing,
fixture and image checks without Electron. Keep discrepancies unclassified
until a matching earlier build has run the same trace and renderer. Earlier 5.x
versions lack the one-second synchronized output contract, so their
[filmstrip results](synchronized-filmstrip.md) provide context only.

## Packaged Linux observations

On xterm.js 6.0, both DOM and software WebGL passed the short case and ten
stress cycles under Xvfb. All 88 shown and hidden cases matched their expected
mode transitions and reference repaints. The four separate process-exit checks
preserved the surviving terminal. The controlled renderer clock tests timeout
policy and does not measure physical presentation latency.
