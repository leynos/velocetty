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

## Local shell experiment

Use a disposable, trusted Linux development account with Bash. This grants real
shell access as that account. The normal fixture still uses replay. Neither
launcher runs in the application or ships in the package. Install the locked
dependencies, build node-pty in app for the host Node ABI and install
Playwright Chromium. Linux needs Bash and procps-ng with `/usr/bin/pgrep -A`
support. Run from the checkout root. Node runs the native binding because this
probe measures the Node PTY host.

```bash
bun test/browser-terminal/build.ts
for probe in check live-session-stop browser; do
  bun build --target=node --packages=external "test/browser-terminal/service/$probe.ts" --outfile "target/$probe.mjs"
  node "target/$probe.mjs"
done
node target/browser.mjs --interactive
```

The Node client withholds output credit from A for at least 350 ms while B
resizes to 97 by 31 and runs the shared `service/trace.ts` command. The command
splits a UTF-8 character and a colour sequence across writes. The client
verifies 135,168 digits before exit status 7, sends two 65,537-byte inputs to B
and checks both shell PIDs after disconnect and exit. A separate 262,147-digit
request tests a stall before closing the pane. A background writer sends
524,288 digits across a shell exit and a 350 ms stall before status 9. The
browser probe checks both prompts and the red `DONE` cells in the trace
sentinel. Close its window to stop both sessions. Set `CHROMIUM_BIN` to select
a local browser executable.

### Wire version 1

Each binary message begins with version 1, an opcode and ASCII A or B, one byte
each. Integers use network byte order. The launcher passes independent
single-use subprotocols in memory to the fixture origin. Admission expires
after 30 seconds. Six connections can reach the loopback server. Only two can
open shells. Start a fresh launcher after disconnection. Input is never
replayed.

- Open (1) and resize (3) carry unsigned 16-bit columns and rows, limited to
  500 by 250.
- Input (2) and output (6) carry 1 to 16,384 bytes in order. Each pane accepts
  up to 64 KiB in flight in each direction. A paste can also fill a further 64
  KiB of pending input. A larger event than the combined remaining budget
  closes the pane before sending any of that event. The PTY pauses at 64 KiB
  pending output. It reserves another 64 KiB for the crossing chunk and 64 KiB
  for the final kernel tail, for a hard cap of 192 KiB pending per pane. While
  paused, the launcher checks the supervisor every 20 ms. Reading resumes on
  supervisor exit so node-pty's 200 ms close timeout does not discard the tail
  under normal scheduling.
- Credit (4) carries an unsigned 32-bit count. The browser acknowledges
  output when xterm completes its write. The host acknowledges input after the
  Linux PTY accepts the bytes. Excess credit or queue overflow ends the
  affected connection. Shell exit waits for pending output to drain.
- Close (5) has no payload. Exit (7) carries an unsigned 32-bit status.

A Bash supervisor keeps the PTY session alive after the interactive shell
exits. Every 50 ms it checks for other live session members, excluding itself
and the observer. This preserves backpressure while a surviving child writes.
Even an idle background job delays the exit status until it finishes. Closing
the pane still stops the session.

The fixture and Electron use `app/pty-spawn.ts` to load the application’s
native PTY binding. The fixture keeps the shell, environment and flow control
separate from Electron’s profile and fallback policy. On Linux the fixture uses
the master descriptor exposed by node-pty 1.1 to count accepted bytes. A
non-blocking write retries on `EAGAIN`. Recheck that adapter when updating
node-pty. The input credit measures kernel acceptance, not shell processing.

The live shutdown probe sends SIGTERM to a disposable launcher, both with a
resistant shell and after normal shell exit with a resistant child. The
launcher waits 400 ms before escalation and up to a further second for exit. It
records the leader at spawn. It rescans the session during both phases, so a
surviving child that starts another worker after the shell exits cannot hide
that worker from the next poll. Before the new PTY session appears, teardown
retains only the captured leader PID and start time in its inherited session;
it never signals that inherited session as a group. Once the leader reaches its
PTY session, teardown requires that session ID. It rejects a reused leader PID
before and after each scan and checks process identity before each signal.
Losing the controlling terminal on shell exit does not change session
ownership. The identity check and signal are separate operations. Processes
that leave the session are outside this cleanup boundary. A shutdown timeout is
reported as a failure.
