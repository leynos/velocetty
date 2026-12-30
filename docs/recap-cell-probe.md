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
Each records two input chunks, a viewport width, nine expected lines and four
foreground/background RGB pairs. The pairs correspond to ▘, ▝, ▗ and ▖ in that
order. Captions and the time stamp use the first pair. The unit test checks the
generated frames against the entire fixture and pins SHA-256
`aa6125ac83043b6e0ba7f473955154c8bde85980851b3df759cf7095459e9a71` over the
concatenated UTF-8 input.

The opening and closing scenes fit the pinned player's 28 × 9 minimum. The
middle scene deliberately forces the cell path at 10 × 9, below that limit. The
generator clears the entire display on every frame and paints six rows of
quadrants with an explicit foreground and background change per cell. It uses a
rotating synthetic palette and absolute row positions. It omits the media
decoder, image quantization, adaptive layout and incremental drawing.

The quiet shell keeps the mounted terminal available. This replay calls
`term.write` directly. Its timings exclude the synthetic PTY driver in
[#342](https://github.com/leynos/velocetty/issues/342), IPC and application
output acknowledgements. The separate PTY replay below measures the shell
writer and mounted parser paths. Every recap update ends normally. For the
separate [#350](https://github.com/leynos/velocetty/issues/350) recovery
checks, see the
[abandoned update results](https://github.com/leynos/velocetty/blob/e6f2677e54641fde35111696a98a6b12804a63bb/docs/abandoned-update.md#packaged-linux-observations)
in [PR #432](https://github.com/leynos/velocetty/pull/432). They cover delayed
and withheld terminators, hidden and restored terminals and process exit.

Follow the [filmstrip setup](synchronized-filmstrip.md). From the worktree
root, set `APP` to the absolute path of a packaged executable and `OUT` to a
fresh directory name in an expiring scratch task. The launcher checks the
loaded application, records the artefact digest and verifies both the xterm
generation and the active renderer.

```bash
bun test --isolate test/unit/recap*.test.ts
unset WAYLAND_DISPLAY
xvfb-run -a bun test/replay/recap/run.ts "$OUT" packaged "$APP" webgl 6.0
```

Repeat with DOM on 6.0, Canvas and WebGL on 5.3, and Canvas, DOM and WebGL on
5.5. Use matching builds and fresh output for each run. Supply renderer names
in lower case. Each invocation runs at 15, 30 and 60 frames per second and once
without a pacing timer. Append `--stress` for ten rounds of those four passes.

## Replay through the PTY

The [recap-v1 corpus](../test/replay/fixtures/recap-v1/manifest.json) uses the
[#341](https://github.com/leynos/velocetty/issues/341) one-way fixture
contract. Its committed 113,328-byte trace has two chunks and one SHA-256
prefix checkpoint per frame. The first chunk enters the alternate screen; a
unique OSC title marker after the final frame is the corpus sentinel. The
offline fixture remains the independent cell oracle. A local checkout of
`baud-to-the-bone` can validate the corpus with
`bun src/cli.ts verify /path/to/velocetty/test/replay/fixtures/recap-v1`.

Use matching packaged xterm.js 6 builds for WebGL and DOM. The launch checks
the loaded xterm generation, renderer and application artefact digest. Each
invocation drives the same trace through the
[#342 PTY writer](../test/replay/pty.ts) at nominal 15, 30, 60 and unpaced
schedules:

```bash
unset WAYLAND_DISPLAY
xvfb-run -a bun test/replay/recap/pty-run.ts "$OUT" packaged "$APP" webgl 6.0
xvfb-run -a bun test/replay/recap/pty-run.ts "$OUT_DOM" packaged "$APP" dom 6.0
```

For each frame, the runner sends the start and end byte ranges separately,
waits for the parser, and compares the observed xterm write bytes and prefix
SHA-256 with the corpus checkpoint. It records writer requests and emissions
separately from those observed bytes. It resizes xterm to 28, 10 and 28 columns
at frames 0, 8 and 16, then checks all nine rows, RGB colours, the final
cursor, scroll position, wrap mode and synchronized-output release. The JSON
report records the resize events, checkpoint states, observed times, delivered
image hashes and the exact loaded artefact digest.

The per-frame parser barriers, cell reads and reference captures delay the next
submission. `rate` is a requested schedule, not an achieved frame rate. The PTY
runner also captures compositor callbacks and matches completed frame images.
Unmatched callbacks remain unclassified; the direct-write probe's separate
split-paint controls provide the atomicity check. Neither probe measures
monitor scan-out or an interactive media decoder.

On Linux Xvfb with software rendering, one xterm.js 6 run per renderer
delivered all 113,328 bytes at all 24 prefix checkpoints in each schedule.
WebGL and DOM each presented 24 distinct completed frames in all four passes.
The callback stream had four to six unmatched images per pass, retained for
inspection in the per-rate JSON and PNG captures. These are correctness
observations on a shared host, not frame-rate or native GPU qualifications. A
packaged xterm.js 5.3 WebGL control also matched all byte and cell checkpoints,
but it does not support the synchronized-output mode.

## Read the evidence

The probe enters the alternate screen, hides the cursor and disables wrapping
during the paint. The middle eight frames narrow from 28 columns to ten,
splitting the review caption. The final eight return to 28 columns. Each
completed frame must match the fixture's cell contents, widths, RGB values, row
boundaries and cursor at column three of row nine. The probe checks the buffer
and scroll offset, and writes past the last column after each pass to verify
that wrapping works again.

A separate untimed pass saves `references.json` and terminal pictures before,
inside and after each DEC 2026 update. On xterm 6.0, the intermediate picture
must equal the previous picture and the final one must change. On earlier
versions, the intermediate picture records the behaviour of the control. The
wide crop stays fixed during the narrow scene. Each PNG filename is its hash. A
second paint without the brackets produces a `control` image for each
interrupted frame. This must differ from both the start and completed images.

Each per-rate report, such as `0-30.json`, separates three observations.

- `submitted` and `parsed` record the time of each write and parser callback.
  Each scheduled frame has two writes.
- `renders` records xterm render notifications and the parser stamp at that
  instant. Notifications may repeat or combine multiple writes.
- `captured` records Electron frame subscription callbacks. `delivered.matched`
  gives the completed reference index or null for each callback. Repeated
  matches count once towards `distinct`. Every rate must deliver the last frame.

For null matches, `transition`, `partial` and `unresolved` contain zero-based
indices into `captured`. A transition matches a pre-update image, including the
scene after resize. A partial matches an unbracketed split control and fails
the 6.0 check. Inspect each unresolved PNG for other visible artefacts before
drawing conclusions about atomic presentation.

The subscription and parser clocks each start at their own observation point.
Frame capture adds overhead. Results describe sampled Electron output and
cannot establish monitor scan-out timing or exclude every transient. Compare
any discrepancy against the same renderer on the preceding build before
classifying a regression.

## Packaged observations

On Linux Xvfb with software rendering, all seven configurations delivered 48
parser callbacks for 48 submissions at each rate. The four rate columns count
distinct completed images out of 24 per pass. The last column counts all
callbacks matching a split control across the four passes. These single runs on
a shared host cannot establish a performance ranking.

| xterm.js | Renderer | 15 fps | 30 fps | 60 fps | Unpaced | Split matches |
| -------- | -------- | -----: | -----: | -----: | ------: | ------------: |
| 5.3      | Canvas   | 3      | 22     | 11     | 4       | 23            |
| 5.3      | WebGL    | 22     | 4      | 3      | 3       | 30            |
| 5.5      | Canvas   | 22     | 6      | 2      | 4       | 29            |
| 5.5      | DOM      | 21     | 23     | 11     | 5       | 7             |
| 5.5      | WebGL    | 21     | 22     | 11     | 5       | 3             |
| 6.0      | DOM      | 22     | 24     | 11     | 4       | 0             |
| 6.0      | WebGL    | 23     | 24     | 11     | 3       | 0             |

_Table 1. Distinct completed images and split-control matches by renderer and
pace._

In the untimed pass, both 6.0 renderers held the previous image for all 24
updates. Every 5.x configuration changed its image during all 24 updates. The
[capture index](evidence/issue-352/observations.json) records the build
digests, rate counts, control matches and manual inspection of every unresolved
callback. A rate of zero denotes the unpaced pass.

All 32 unresolved callbacks came from WebGL. Of these, 27 showed blank crops at
startup or around a resize. Five initial callbacks showed coloured backgrounds
without foreground glyphs. These are visibly incomplete images. They occurred
on 5.3, 5.5 and 6.0, including 6.0 at 15 and 30 fps. The captures alone cannot
identify the cause or establish a migration regression. In particular, the 6.0
[background-only image](evidence/issue-352/background-only-833ee9eb.png)
differs from both the [split paint](evidence/issue-352/6.0-webgl-split.png) and
the [completed frame](evidence/issue-352/6.0-webgl-completed.png).
