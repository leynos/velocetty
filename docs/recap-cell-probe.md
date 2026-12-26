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

From the worktree root, use an expiring scratch evidence directory and the
matching executable and application entry from a built checkout. Repeat for
each renderer. Choose `canvas`, `dom` or `webgl`. The runner checks the
observed backend and rejects mismatches.

```bash
bun test test/unit/recap-frames.test.ts
xvfb-run -a bun test/replay/recap/run.ts "$EVIDENCE" "$ENTRY" "$ELECTRON" webgl
```

The fixture uses the mounted xterm write API with a quiet shell. This isolates
rendering from PTY reflow traffic. Entering the alternate screen protects
scrollback. Each frame brackets two writes with DEC mode 2026, disables
wrapping while painting, draws foreground and background RGB cells, writes a
caption and frame number, then restores wrapping. The middle eight frames use
ten columns instead of eighteen. Each rate checks every frame's cells, cursor
and scroll position, then writes past the last column to verify wrapping.

The test pins SHA-256
`5abbda989d55b4f34d53f0b055cbf651d27da50b1683db0b5a71c57ef0205aa8` over the
concatenated frame bytes. Reports for 15, 30 and 60 frames per second and a
bounded unpaced pass record submitted writes, parser callbacks and renderer
events. A stamp is the visible frame number in the terminal buffer when the
renderer reports an update. Repeated and missing stamps distinguish coalescing
from completed writes. These notifications cannot establish atomic presentation
at the compositor. Use the filmstrip probe in #345 to qualify synchronized
output on xterm 6.
