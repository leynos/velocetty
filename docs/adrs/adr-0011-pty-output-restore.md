# ADR 011. Bound pending terminal output and wait for a fresh frame on restore

## Status

Proposed on 2026-12-21 for
[issue 316](https://github.com/leynos/velocetty/issues/316).

## Context

A busy terminal can receive output faster than xterm parses it. After a hidden
pane becomes visible, displaying intermediate states can make clocks and
spinners race. [Packaged measurements](../hidden-terminal-replay.md) reproduced
the sweep with a forced parser stall. Ordinary Linux runs did not establish
that background timer throttling causes the symptom.

## Decision

Keep Electron background throttling and xterm scheduling unchanged. Preserve
the ordered stream, including cursor movement, escape sequences and terminal
queries. Track cumulative UTF-8 byte offsets independently for each session.
Wait for parser completion of every forwarded write before acknowledging its
source group. If a plugin throws or rejects before forwarding any data, release
its credit in order without replaying potentially filtered content. Pause the
pseudo-terminal (PTY) at 512 KiB outstanding and resume at or below 128 KiB.
The gap lets the parser drain several batches before admitting another burst.

Treat a pane behind Settings as hidden even when its terminal tab remains
selected. Re-evaluate WebGL eligibility on both Settings transitions. When a
pane returns, flush the producer's batch and capture its offset once. Keep the
surface hidden until xterm reaches that offset and renders a refresh. Later
output cannot move the target. Restore visibility after two seconds even if the
parser or renderer stalls. Cancel the wait on hide or close.

## Consequences

The
[delivery protocol](../developers-guide.md#terminal-output-during-hide-and-restore)
allows parsing in hidden panes without allocating WebGL contexts to them. A
crossing batch and bytes already in flight can exceed the high watermark.
Backpressure can block the child, including its input handling. The timeout can
expose stale output. These limits need separate measurements when tuning the
thresholds.

Waiting for an empty queue could starve a busy terminal indefinitely.
Discarding historical writes could corrupt the terminal state. Disabling
throttling for the entire window would change visibility behaviour and power
use without evidence that it prevents the failure.
