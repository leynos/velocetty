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
The probe ends a frame early and holds the next across the cancelled frame's
deadline. The new frame must still be synchronized 1,100 ms after the previous
timer started and less than 1,000 ms after its own timer started. The probe
repeats both checks with the tab shown, hidden and restored. It arms each timer
while visible because a paused renderer can skip refreshes. For the hidden
checks it switches away before advancing to each deadline. `boundary.json`
records elapsed times, mode and active tab state.

A separate application exercises shell exit with two tabs. Both shells accept
keyboard commands with echo disabled. The original terminal must parse EXIT
while active and synchronized. The probe records the first buffered refresh on
the renderer's monotonic clock before sending `finish-exit`. It samples the
same clock after the marked original terminal and second tab have disappeared
and checks that exactly one pane remains. Removing the terminal follows shell
exit, so the elapsed time is an upper bound on the time to exit. The probe
requires an interval of at least zero and strictly less than 1,000 ms. No
terminator is sent to the exiting shell.

The directory with the `-exit` suffix contains `exit.json`. Its `timing` object
records the refresh origin, observation time, elapsed milliseconds and the
remaining pane and tab counts. A single pane can have no visible tab labels. If
the deadline is missed or teardown cannot be established, the probe saves the
available timing and handshake evidence with status `unproven_exit` and fails
the run. This does not establish a renderer defect.

The surviving shell starts and releases a synchronized SURVIVOR frame, clears
the display to RESET and repaints SURVIVOR without synchronization. The probe
checks all three parser states and saves `survivor.png`, `reset.png` and
`reference.png` with their hashes. The survivor and reference images must
match, and the reset image must differ from both. Three identical stale
pictures fail even when the parser state is correct. This check makes no claim
about whether the exiting pane paints before it closes.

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

### Identifying the tested package

The runtime mode probe identifies the 6.0 generation. To establish the patch
version separately, I compared the source map in the tested Linux archive with
the [6.0.0 npm tarball][tarball]. Its SHA-512 matched the integrity entry in
the [migration lockfile][lock]. All 120 mapped sources under
`node_modules/@xterm/xterm/` matched the corresponding files under `package/`
byte for byte. This comparison applies to these artefacts only.

| File                     | SHA-256                                                            |
| ------------------------ | ------------------------------------------------------------------ |
| `app.asar`               | `0f1cfc0978aff9ccd450c54e79426a17792a9e0ec42e514c0ec6246306597e0c` |
| `renderer/bundle.js`     | `341c946b89de65a2af7bb2020e3dfd7227bdb903761c09403e45cb3cdd19c867` |
| `renderer/bundle.js.map` | `109f7959af8e340b246642a7ab7ad5a0bc27afc9b9b0cc530069a1bde9c3a9be` |

To repeat the comparison, check `build.artifact.sha256` in the trial and exit
reports against the archive. Extract the two renderer files from that archive
with `@electron/asar`. For each matching entry in the map's `sources` array,
compare the UTF-8 bytes of `sourcesContent` at the same index with the tar
member after replacing the path through `@xterm/xterm/` with `package/`. Repeat
the version check for a new build even if the mode probe still passes.

[tarball]: https://registry.npmjs.org/@xterm/xterm/-/xterm-6.0.0.tgz
[lock]: https://github.com/leynos/velocetty/blob/5ab00c5528fcca0a55187bef8070ebf7482e8dbf/bun.lock
