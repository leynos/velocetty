# ADR 017: Launch desktop SSH links through the main process

## Status

Accepted on 28 December 2026 for
[issue #242](https://github.com/leynos/velocetty/issues/242).

## Context

A desktop activation can arrive before a window is ready. The terminal may also
be running an interactive program whose input is unrelated to shell commands.
Quoting a string for the configured shell cannot account for either case.

## Decision

The main process validates the address and launches the system OpenSSH client
in a new pseudo-terminal (PTY). Login, port and host travel as separate
arguments. Remove the renderer's `open ssh` handler and shell-text submission.
Queue early activations until the destination can receive session events. The
startup queue is used only while the window creator is not ready. After
readiness, a missing or failed creator is an explicit routing failure, not a
second startup queue.

Keep notification navigation separate. Accept only HTTP and HTTPS when
receiving a notification and again when following its link.

## Alternatives and consequences

Delegating the SSH URL to the operating system could reopen Velocetty as the
registered handler. Running through a shell would preserve aliases but would
depend on its grammar. Direct execution supports OpenSSH configuration and
requires a system client. An empty window requests one local session if launch
fails. A connection failure after launch ends that session without retrying the
destination through a shell.

See the [migration guide](../migration-ssh-links.md) for accepted addresses.
