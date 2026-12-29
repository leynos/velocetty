# Architectural decision record (ADR) 019 for OSC 52 clipboard access

## Status

Accepted for [issue 324](https://github.com/leynos/velocetty/issues/324) and
[pull request 440](https://github.com/leynos/velocetty/pull/440).

## Date

2026-12-29.

## Context and problem statement

Terminal applications can use OSC 52 to request or replace the desktop
clipboard. A terminal stream is untrusted input. Query responses can disclose
private clipboard text, and replies must return only to the pane that made the
request. The renderer also needs a narrow path to the privileged main-process
clipboard adapter.

## Decision outcome

- Clipboard access is off by default. A profile must opt in to `write` or
  `ask`.
- `write` permits terminal output to replace clipboard text. It does not permit
  queries to read clipboard contents.
- `ask` permits writes and requires a separate consent decision for every
  query. Consent is shown in the requesting pane, expires after ten seconds,
  and is denied if that pane is no longer active when the decision completes.
- A single prompt may be open in a window. A ten-second cooldown starts after
  the prompt closes, including a declined or expired decision.
- The renderer composition root creates the window-wide consent limiter and
  diagnostic sink. `ClipboardServicesContext` injects them into all panes. The
  limiter alone owns pending-prompt and cooldown state; the presenter owns only
  the requesting pane's dialog lifetime.
- Clipboard protocol handling accepts only the `c` or empty selector and
  limits decoded UTF-8 text to 64 KiB. Malformed, oversized, and non-canonical
  payloads are rejected.
- The main process resolves a mode request against the sending window and the
  session's existing profile. Any unresolved lookup fails closed to `off`.
- Each response is sent through the originating pane's transport UID. It does
  not follow the selected session.
- `createTermClipboardHandler` composes each pane's policy and parser handler
  from explicit identity, activity, container, transport, timer, limiter, and
  diagnostic inputs. It returns the xterm handler and its pane-owned disposable;
  `Term` only registers and disposes them.
- The renderer policy separates the purpose-shaped ports for
  `replyWithApprovedClipboardText` and writes plain text through a separate
  write operation. OSC selectors, base64 conversion, reply framing, and
  protocol rejection stay in the protocol adapter.
- Diagnostics use fixed reason codes and bounded counters. They exclude
  clipboard text, session identifiers, profile names, and exception messages.

The restricted bridge command `clipboard.getSessionOsc52Mode(uid)` returns only
`off`, `write`, or `ask`. Renderer plug-ins that rely on Node integration or
Electron remote access must migrate to dedicated bridge commands when renderer
isolation is enabled.

## Consequences

Clipboard reads require a user action and a live, active requesting pane.
Existing configurations remain denied by default. Plug-ins cannot use the OSC
52 bridge to gain a general clipboard or Node capability.

Policy tests use fake ports and synthetic clipboard text. Tests do not read or
write the host clipboard. See the
[design boundary](../velocetty-design.md#osc-52-remote-clipboard) and the
[user permissions guide](../osc52.md) for implementation and usage details.
