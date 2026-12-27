# Browser terminal fixture v1

Build the same static entry for the browser and Electron. Use the repository
lockfile with React 19.2.4, xterm.js 6.0.0, Fit 0.11.0 and WebGL 0.19.0.
Publish the commit ID with each P-1 comparison. Select a locally installed
Chromium with CHROMIUM_BIN if the Playwright cache differs.

```bash
git rev-parse HEAD
bun test/browser-terminal/build.ts
timeout 150 xvfb-run -a bun test/browser-terminal/check.ts
```

Load target/browser-terminal-v1/index.html from the same build in Servo. The
static bundle uses no privileged host imports. The test launcher uses a
separate sandboxed, isolated Electron window. Keep the test profile and
compiled assets in the worktree. The normal Electron entry is unchanged.

## Host protocol

Import the BrowserTerminalHost type through lib/transport. Subscribe before
opening a session. Each open carries a fresh session identifier and positive
column and row counts. A resize replaces those dimensions. Replay is
independent of dimensions and lets xterm reflow the existing rows. Input and
output are ordered byte arrays per session. Send credit only after the xterm
write callback and only for the delivered length. Each of two sessions starts
with 65,536 bytes of output credit. Reject excess credit, unknown sessions and
writes beyond available credit. Close releases the session. Exit ends input and
includes a process status. A future network adapter must validate the wire
format and never resend uncertain input.

## Replay and limitations

The fixture writes rows A-0 through A-79 and B-0 through B-79 separated by
CRLF. Pane A takes focus on startup. Press Shift+K, select B, type x, select B
again and type yz. Each selection focuses the terminal without a second click.
Split leaves focus on its button. Resize A and switch back. Both hosts returned
A-79K and B-79xyz.

Chromium fitted 105 columns and 35 rows with 45 lines of scrollback. Electron
fitted 82 columns and 27 rows with 53 lines of scrollback. The cursor was in
column four on the last visible row before input. Treat host font metrics as a
comparison variable.

The fixture imports the application defaults, font stack, terminal sizing
styles, xterm stylesheet and fit add-on. It honours the command interception
flag but has no shortcut manager, plugins, telemetry or shell. The default
renderer is the DOM renderer. Select WebGL with `?renderer=webgl`. Each pane
reports its selected renderer in `data-renderer` and logs its pane and
renderer. For example, `Terminal fixture A WebGL` confirms that A loaded the
add-on. A later `Terminal fixture A DOM (WebGL unavailable)` records fallback.
The fixture returns to DOM on WebGL failure or context loss. It omits the
production pool and transparent themes. Empty composition commits send no
input. Identical real keystrokes remain separate. The historical 5.3 control
remains on #413.

## External host spike

The Linux x86-64/X11 development launcher accepts one absolute path to a
trusted foreground executable. Start with the stock Servo executable and
replay. No native shell module loads in replay mode. Build from the repository
root with the locked dependencies. Node runs the launcher to match the native
PTY host ABI.

```bash
bun test/browser-terminal/build.ts
bun build --target=node --packages=external test/browser-terminal/service/host.ts --outfile target/host.mjs
node target/host.mjs "$SERVO" --replay
node target/host.mjs "$SERVO" --replay --webgl
```

The host gets one argument, the loopback page URL. Leave Chromium and Servo
origin policy enabled. The server admits three static assets with the exact
loopback Host header. It restricts scripts to that origin and connections to
the specific WebSocket service in live mode. Choose **A**, **B** or **Split**
to switch layout without replacing either terminal. Check that each pane fits
after resizing and receives only its own input.

In the WSL2 X11 probe, stock Servo 0.8.0 (`4e136d8ef`) and 0.9.0 (`d3c09dcb1`)
each accepted three injected keys and displayed `A-79xyz` after the empty
composition fix. Ctrl+W did not terminate either foreground host and the probe
bounded both launches with a timeout. Clean shutdown, human typing, native
Linux and the custom runtime remain unqualified. Chromium accepted distinct
commands in the two live panes. Its WebGL probe selected WebGL with SwiftShader
and DOM with WebGL disabled.

The custom Tauri 3 runtime revision remains unqualified until
leynos/tauri-runtime-servo#44. The following command is a proposed contract for
that development host. Never select live mode for an arbitrary browser. It
hands real shell access to the executable.

```bash
node target/host.mjs "$TRUSTED_TAURI_HOST" --live
```

The host must read one JSON line on standard input with `origin` and `grants`.
Each grant contains `session`, `protocol` and `url`. Inject
`window.fixtureGrants` once, only in the trusted top-level document at the
exact supplied origin, before the entry script executes. Reject navigation away
from that page. Do not log or persist the grants. Keep the host process in the
foreground. Close the window to exit. The launcher forwards SIGINT and SIGTERM,
escalates to SIGKILL after three seconds and releases listeners and sessions on
host exit or startup failure. Return to the usual Electron development command
without changing application settings.

## Local shell experiment

Use a disposable, trusted Linux development account with Bash. This grants real
shell access as that account. The normal fixture still uses replay. Neither
launcher runs in the application or ships in the package. Install the locked
dependencies, build node-pty in app for the host Node ABI and install
Playwright Chromium. Run from the checkout root. Node runs the native binding
because this probe measures the Node PTY host.

```bash
bun test/browser-terminal/build.ts
for probe in check check-site browser; do
  bun build --target=node --packages=external "test/browser-terminal/service/$probe.ts" --outfile "target/$probe.mjs"
  node "target/$probe.mjs"
done
node target/browser.mjs --interactive
```

The shared trace in `service/check.ts` stalls A with 90,000 digits while B
resizes to 97 by 31 and prints a split UTF-8 character and colour sequence. It
checks both shell PIDs after disconnect and exit. The site probe checks origin
shutdown on startup failure and ensures grants stay out of the page source. The
browser probe sends distinct shell commands to both panes and checks their
output. Close its window to stop both sessions. Set `CHROMIUM_BIN` to select a
local browser executable.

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
  at most 64 KiB of input over its lifetime.
- Credit (4) returns an unsigned 32-bit byte count after xterm completes a
  write. Each shell starts with 64 KiB of output credit and can hold a further
  64 KiB pending. The host pauses the PTY when credit runs out. Excess credit
  or queue overflow disconnects the pane.
- Close (5) has no payload. Exit (7) carries an unsigned 32-bit status.
