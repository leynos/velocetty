# Replay a synthetic terminal recap

This original cell generator follows the display protocol in OpenAI Codex
[display.rs](https://github.com/openai/codex/blob/4c4bec5c32c12735445d54f3a6e9117ef55aa791/codex-rs/tui/src/recap/display.rs)
and
[player.rs](https://github.com/openai/codex/blob/4c4bec5c32c12735445d54f3a6e9117ef55aa791/codex-rs/tui/src/recap/player.rs)
at the same pinned revision, published under the
[Apache licence, version 2.0](https://github.com/openai/codex/blob/4c4bec5c32c12735445d54f3a6e9117ef55aa791/LICENSE).
It uses its own synthetic figures, alternating quadrant glyphs and fixed
24-tick clock. It has no dependency on upstream source, history, accounts,
audio or image protocols. The captions describe commits, reviews and releases.
Render time affects pacing measurements only.

## Run the offline workload

The [offline fixture](../test/replay/recap/fixture.json) contains 24 frames.
Each records its two input chunks, viewport width, four expected lines and
foreground red channel. The green and blue channels are 99 and 71. All painted
cells use background RGB (3, 10, 24). The unit test checks the generated frames
against the entire fixture and pins SHA-256
`5abbda989d55b4f34d53f0b055cbf651d27da50b1683db0b5a71c57ef0205aa8` over the
concatenated UTF-8 input. The synthetic generator replaces the upstream player
and media decoder. It directly writes quadrant cells and captions to the
mounted terminal with a quiet shell.

Follow the [filmstrip setup](synchronized-filmstrip.md). From the worktree
root, set `APP` to the absolute path of a packaged executable and `OUT` to a
fresh directory name in an expiring scratch task. The launcher checks the
loaded application, records the artefact digest and verifies both the xterm
generation and the active renderer.

```bash
bun test --isolate test/unit/recap-frames.test.ts
unset WAYLAND_DISPLAY
xvfb-run -a bun test/replay/recap/run.ts "$OUT" packaged "$APP" webgl 6.0
```

Repeat with DOM on 6.0 and Canvas and WebGL on 5.3 and 5.5, using the matching
build and fresh output for each run. Supply renderer names in lower case. Each
invocation runs at 15, 30 and 60 frames per second and once without a pacing
timer. Append `--stress` for ten rounds of those four passes.

## Read the evidence

The probe enters the alternate screen, hides the cursor and disables wrapping
during the paint. The middle eight frames narrow from 18 columns to ten,
splitting the review caption. The final eight return to 18 columns. Each
completed frame must match the fixture's cell contents, widths, RGB values, row
boundaries and cursor at column three of row four. The probe checks the buffer
and scroll offset, and writes past the last column after each pass to verify
that wrapping works again.

A separate untimed pass saves `references.json` and terminal pictures before,
inside and after each DEC 2026 update. On xterm 6.0, the intermediate picture
must equal the previous picture and the final one must change. On earlier
versions, the intermediate picture records the behaviour of the control. The
wide crop stays fixed during the narrow scene. Each PNG filename is its hash.

The per-rate report, such as `0-30.json`, separates three observations:

- `submitted` and `parsed` record the time of each write and parser callback.
  Each scheduled frame has two writes.
- `renders` records xterm render notifications and the parser stamp at that
  instant. Notifications may repeat or combine multiple writes.
- `captured` records Electron frame subscription callbacks. `delivered` matches
  the captured images to the 24 completed references. Repeated matches count
  once towards `distinct`, and an unmatched capture has a null index. Inspect
  the corresponding images before attributing an unmatched sample to a partial
  update. The last frame must be delivered at every rate.

The subscription and parser clocks each start at their own observation point.
Frame capture adds overhead. Results describe sampled Electron output and
cannot establish monitor scan-out timing or exclude every transient. Compare
any discrepancy against the same renderer on the preceding build before
classifying a regression.

## Packaged observations

On Linux Xvfb with software rendering, all seven configurations delivered 48
parser callbacks for 48 submissions at each rate. The table counts distinct
matching Electron images out of 24 expected scenes. Each cell is one run on a
shared host. These counts do not measure physical display refreshes or
establish a performance ranking.

| xterm.js | Renderer | 15 fps | 30 fps | 60 fps | Unpaced |
| -------- | -------- | -----: | -----: | -----: | ------: |
| 5.3      | Canvas   | 12     | 22     | 11     | 4       |
| 5.3      | WebGL    | 22     | 23     | 12     | 5       |
| 5.5      | Canvas   | 22     | 22     | 11     | 4       |
| 5.5      | DOM      | 3      | 3      | 13     | 3       |
| 5.5      | WebGL    | 4      | 17     | 11     | 4       |
| 6.0      | DOM      | 22     | 24     | 3      | 3       |
| 6.0      | WebGL    | 22     | 24     | 13     | 3       |
