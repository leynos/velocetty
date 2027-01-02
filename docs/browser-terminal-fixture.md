# Browser terminal fixture v1

Build the same static entry for the browser and Electron. Use the repository
lockfile with React 19.2.4, xterm 5.3.0, Fit 0.8.0, Canvas 0.5.0 and WebGL
0.16.0. Publish the commit ID with each P-1 comparison. Select a locally
installed Chromium with CHROMIUM_BIN if the Playwright cache differs.

```bash
git rev-parse HEAD
bun test/browser-terminal/build.ts
timeout 150 xvfb-run -a bun test/browser-terminal/check.ts
```

Run the commands above and the scoped build below as a required fixture check
before merging changes to the browser entry. The `check.ts` probe is the only
check of the assembled UI wiring. It runs outside `make test`. It checks both
panes in Chromium and Electron with the default WebGL setting disabled. Expect
Canvas on both legacy panes and DOM on both scoped panes. Keep
`XTERM_SCOPED_ROOT` set consistently for the build and probe. Unset it for the
legacy run. The unit suite checks the two fallback adapters separately.

Load target/browser-terminal-v1/index.html from the same build in Servo. The
static bundle uses no privileged host imports. The test launcher uses a
separate sandboxed, isolated Electron window. Keep the test profile and
compiled assets in the worktree. The normal Electron entry is unchanged.

## Host protocol

Import the BrowserTerminalHost type through lib/transport. Subscribe before
opening a session. `send` returns `void`; the replay host reports a rejected
request by throwing `Error`. It rejects these cases:

- `open`: `Invalid terminal size` for non-positive, fractional, non-finite or
  unsafe dimensions; `Invalid replay session` for an open or closing session
  ID, or when two sessions are already open.
- `resize`: `Invalid terminal size` for invalid dimensions; `Unknown session`
  when the session is not open.
- `input`: `Unknown session` when the session is not open;
  `Outside replay credit` when the bytes exceed that session's remaining
  allowance.
- `credit`: `Unknown session`; `Invalid credit` for a non-positive or unsafe
  byte count; `Excess credit` when the byte count would raise its allowance
  above 65,536.
- `close`: `Unknown session` when the session is not open, except during
  synchronous `exit` delivery for that ID. The host accepts the cleanup close
  without emitting another exit and releases the ID once delivery ends.

For a known session, empty input and output arrays do nothing: they emit no
event, schedule no terminal write and return no credit. Each open starts with
65,536 bytes of output credit. Input and output are ordered byte arrays per
session; send credit only after the xterm write callback and only for the
delivered length. Replay is independent of dimensions and lets xterm reflow
existing rows.

The replay host activates a session and synchronously delivers its initial
`data` event before `send(open)` returns. If a host exits while opening,
earlier data events are followed by `exit` in dispatch order, still within the
open call. Input sent from a listener waits behind the current data for the
same session. A nested close finishes delivering queued data before publishing
exit. During that drain the host accepts credits and repeated closes, but no
new input or resizes. Listener exceptions propagate through the current `send`.
On `exit`, `connectSession` disables input, unsubscribes and sends one `close`
in that order. A future network adapter must validate the wire format and never
resend uncertain input.

## Replay and limitations

The fixture writes rows A-0 through A-79 and B-0 through B-79 separated by
CRLF. Select A-79, switch to B, type xyz, resize A and switch back. Both hosts
returned A-79 and B-79xyz. Chromium fitted 108 columns and 35 rows with 45
lines of scrollback. Electron fitted 85 columns and 27 rows with 53 lines of
scrollback. The cursor was in column four on the last visible row before input.
Treat host font metrics as a comparison variable.

The fixture imports the application defaults, font stack, terminal sizing
styles, xterm stylesheet and fit add-on. It honours the command interception
flag but has no shortcut manager, plugins, telemetry or shell. The default
opaque theme selects Canvas with WebGL disabled. The fixture can use WebGL when
enabled and supported. It omits the production pool, recovery policy and
transparent themes. It uses the default xterm cursor and palette apart from
foreground and background. It omits the production Unicode 11 and image
add-ons. Character widths and image output therefore remain outside the
comparison.

## Scoped comparison

Set `XTERM_SCOPED_ROOT` to a separate installed worktree from #434. This
selects its scoped xterm, fit and WebGL packages at build time. Leave the
variable unset for the legacy build. Rebuild before each comparison.

```bash
export XTERM_SCOPED_ROOT=../issue-321-xterm-six
bun test/browser-terminal/build.ts
timeout 150 xvfb-run -a bun test/browser-terminal/check.ts
```

The scoped build uses the built-in DOM fallback from #320. It does not load the
retired Canvas add-on. Both configurations use the same browser entry, replay,
input handler and host contract.

## P-1 trace record

The reference fixture was `90fb1224be0982212b832d97fcbaf8d5aa0dc611`. The
scoped comparison ran fixture `fcb0909ec2132ba210d90f94546f320a901a675d` with
dependencies from `eff7f5cbf917ff0109b2f72ef238dc5fb6951a27` with xterm 6.0.0,
Fit 0.11.0 and WebGL 0.19.0. On Ibara WSL2 under Xvfb, Chrome for Testing
145.0.7632.6 and Electron 45.2.1 produced the following initial measurements.
The final lines after input and resize were `A-79` and `B-79xyz` in all four
runs.

| Host     | Renderer   | Columns | Rows | Scrollback | Cursor row |
| -------- | ---------- | ------: | ---: | ---------: | ---------: |
| Chromium | 5.3 Canvas | 108     | 35   | 45         | 34         |
| Electron | 5.3 Canvas | 85      | 27   | 53         | 26         |
| Chromium | 6.0 DOM    | 105     | 35   | 45         | 34         |
| Electron | 6.0 DOM    | 82      | 27   | 53         | 26         |

P-1 checks two sessions, selection, input and reflow without a PTY. Keep the
[#318](https://github.com/leynos/velocetty/issues/318) 447-byte rapid redraw
trace separate. It measures synchronized output on the packaged PTY path.
Neither comparison qualifies Servo, tracked in leynos/tauri-runtime-servo#44.
