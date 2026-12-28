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
transparent themes. The xterm imports in the entry and check must move together
at the scoped dependency checkpoint. Servo qualification remains with
leynos/tauri-runtime-servo#44.
