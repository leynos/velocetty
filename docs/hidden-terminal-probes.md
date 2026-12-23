# Repeating the hidden terminal measurements

This procedure accompanies the [replay report](hidden-terminal-replay.md). Use
a disposable checkout of `d4c196c396c20141ac3869fb95782baec3e4791e` with
`bun install --frozen-lockfile`. Use a new private home per run, an empty
environment apart from the display, locale, test paths and system path, and a
dedicated X display. Never attach these probes to an existing session. Collect
numbers only. Keep the diagnostic build local.

## Trace points

The following fragments describe the temporary hooks. Use a single window per
instance. Define the arrays once per process. Timestamps are Unix milliseconds
from the same host. Leave the transport payload unchanged.

1. In `app/session.ts` substitute the fixture command for `shell` and
   `shellArgs` in the call to `spawn`. Keep the existing options and give each
   child its own directory. In the inactive-tab case run the fixture in the
   first session and a raw single-byte echo loop in the second. Use
   `tty.setraw(0)` and repeat `os.write(1, os.read(0, 1))` in the latter.
2. In `app/ui/window.ts` allocate `const flushes: unknown[] = []` after
   creating the window. For the diagnostic variant call
   `window.webContents.setBackgroundThrottling(false)` there. Record `minimize`
   and `restore` in a separate array using `window.on`. Before
   `rpc.emit('session data', data)` append the following row.

   ```ts
   flushes.push([data.slice(0, 36), Date.now(), Buffer.byteLength(data.slice(36))]);
   ```

3. In the renderer allocate a shared object on the test window before
   registering the handlers in `lib/bootstrap/renderer-bootstrap.ts`. Use empty
   arrays for `rx`, `done`, `paint`, and `events`, and a map from session UID
   to xterm instance for `terms`. Call the object `trace` below. Sample the
   initial visibility and add the same listener for `visibilitychange`,
   `focus`, and `blur`.

   ```js
   const sample = () => trace.events.push([Date.now(), document.visibilityState, document.hasFocus()]);
   ```

   Immediately after extracting the UID in the session data handler, append the
   receipt. The dispatch and write middleware run synchronously in the tested
   configuration.

   ```js
   trace.rx.push([uid, Date.now(), new TextEncoder().encode(data.slice(36)).length]);
   ```

4. In `lib/store/write-middleware.ts` replace the single write in the
   existing term guard with the following logic. Read `trace` from the same
   window. The receipt index is captured before calling xterm because the
   callback can run synchronously. An unmatched receipt invalidates the
   comparison for that session.

   ```js
   const uid = action.uid;
   const t = term.term;
   if (!trace.terms.has(uid)) {
     trace.terms.set(uid, t);
     t.onRender(() => {
       const b = t.buffer.active;
       const text = b.getLine(b.baseY + b.cursorY)?.translateToString(true);
       const match = /^C(\d+)$/.exec(text ?? '');
       trace.paint.push([uid, Date.now(), match ? Number(match[1]) : null, term.props.isActiveRootGroup]);
     });
   }
   const index = trace.rx.length - 1;
   t.write(action.data, () => trace.done.push([uid, Date.now(), index]));
   ```

5. At collection, iterate the map in the renderer. For each buffer `b`
   record `cursorX`, `cursorY`, and `baseY`. Read all `b.length` rows with
   `getLine(i).translateToString(true)` in memory. Keep the numeric suffixes of
   rows matching `/^D[0-9]+$/`, the result of `rows.includes('END316')`, and
   the digest below for synthetic output only.

   ```js
   const digest = rows.join('\n').split('').reduce((h, c) => (Math.imul(h, 31) + c.charCodeAt(0)) | 0, 0);
   ```

6. In main, check for a stop file every 300 ms. On the first observation,
   clear the interval, save the main arrays, and use
   `window.webContents.executeJavaScript` with a fixed call to the renderer
   collector. Return only plain arrays and the final comparison tuple,
   excluding the term map. Write the result as JSON in the private home before
   calling `app.exit()`. Do not log terminal content on error.

## Controller

Build with `make build-fast` and launch `dist/linux-unpacked/hyper` with
`--user-data-dir` pointing inside the isolated home. Use Xvfb at 1600 × 1000
with 24-bit colour and Openbox. Wait for the first PTY to be ready before
starting the fixture clock. For example, have the child create a ready file and
wait for a start file before setting `start`. For Codex, start timing once the
local server accepts the request. Set `wid` to the isolated Hyper window ID from
`wmctrl -l`. After two seconds perform one operation per run.

| Case       | Enter                           | Return               |
| ---------- | ------------------------------- | -------------------- |
| Foreground | `true`                          | `true`               |
| Minimize   | `xdotool windowminimize "$wid"` | `wmctrl -ia "$wid"`  |
| Cover      | Show the window below           | `wmctrl -c COVER`    |
| Desktop    | `wmctrl -s 1`                   | `wmctrl -s 0`        |
| Tab        | `xdotool key ctrl+shift+t`      | `xdotool key ctrl+1` |

```bash
xmessage -geometry 1600x1000+0+0 -title COVER hide &
sleep 0.2
wmctrl -r COVER -b add,fullscreen
```

Record the start after the operation. For 60 or 600 seconds sample
`/proc/PID/stat` fields 14 and 15 (CPU ticks) and 24 (resident pages) at
two-second intervals including both endpoints. Sum across the process and
children listed recursively by `/proc/PID/task/PID/children`. Convert the
difference in CPU ticks using `getconf CLK_TCK` and divide by elapsed seconds.
Multiply by 100 for CPU percentage. Convert the largest page sum using
`getconf PAGE_SIZE`. This approximation can miss short-lived processes and
children of other threads.

Record `date +%s%3N` immediately before the return command. Wait 150 ms, send
`xdotool key z`, then wait five seconds before creating the stop file. Confirm
tab activation from the sampled active flag. Reject trials that never return to
the original session. For the two-tab control, open the second tab and return
before starting the producer.

Group flushes, receipts, and callbacks by UID. Map callbacks to receipts by
index, then zip receipts to flushes in order. Require matching byte counts and
increasing indices. For continuous output compare only the completed prefix
through the observation interval. At each flush, subtract the bytes of earlier
batches completed strictly before that timestamp, add the new payload size, and
take the maximum running sum. Check the report's restore function against the
synthetic producer timestamps and active render pairs.

## Codex workload

Use the interactive Codex 0.179.0 binary in a fresh directory with `CODEX_HOME`
pointing to an empty subdirectory. Set the following in `config.toml`,
substituting the loopback port and the absolute disposable working directory.
Use no real account, credentials, or workspace files.

```toml
model_provider = "local316"
model = "gpt-5"
check_for_update_on_startup = false

[model_providers.local316]
name = "local316"
base_url = "http://127.0.0.1:PORT/v1"
wire_api = "responses"

[projects."/absolute/test/directory"]
trust_level = "trusted"
```

Bind a Python `http.server.ThreadingHTTPServer` to `('127.0.0.1', 0)`. Read its
selected port from `server_port`. For each POST discard the request body, send
HTTP 200 with `Content-Type: text/event-stream`, and flush `b': heartbeat\n\n'`
once per second for 700 seconds. Disable request logging. Launch the binary with
`-s read-only -a never 'Wait for the local test stream.'`. Wait for the first
POST before starting the visibility scenario. Terminate the server with the
disposable session.

For the repeated ten-minute run, interpose a Python relay between node-pty and
this command. Put the outer PTY in raw mode. Use `pty.fork()` to start the
server and CLI in the child. Copy the outer size to the inner master with
`TIOCGWINSZ` and `TIOCSWINSZ` at startup and on `SIGWINCH`. In the parent, wait
on both descriptors with `select.select`. Forward input unchanged to the inner
master. On each read from the master record only `time.time_ns() // 1_000_000`
and the length, then write the bytes to the outer PTY. Loop on partial writes.
Close on EOF. This measures when bytes are available upstream of the
application. Relay scheduling and kernel buffering remain part of the
measurement.

For the clock sample replace the fixture match in `onRender` with a scan of the
visible rows, joined with spaces in memory. The initial runs matched
`/(?:(\d+)m )?(\d+)s\s*[•·]/`. The repeat removed the separator requirement.
Use the first matching expression below, retaining only an integer or null.
This is specific to the isolated, otherwise idle working indicator. A clock
inside ordinary terminal content could produce a false match.

```js
const seconds = /(?:^|[^0-9])(?:(\d{1,2})m\s*)?(\d{1,3})s\b/.exec(rows);
const minutes = /\b(\d{1,2})m\b/.exec(rows);
const colon = /\b(\d{1,2}):(\d{2})\b/.exec(rows);
if (seconds) return 60 * Number(seconds[1] || 0) + Number(seconds[2]);
if (minutes) return 60 * Number(minutes[1]);
if (colon) return 60 * Number(colon[1]) + Number(colon[2]);
return null;
```

## Selected trace records

The one-minute artificial stall used the report's OSC handler. These rows from
the ten-minute **ordinary** minimized fixture instead illustrate a delivery
delay at restore. Times are milliseconds relative to the request. The batch
numbers are one-based within the session.

| Batch | Bytes | Flush | Receipt | Completion |
| ----- | ----- | ----- | ------- | ---------- |
| 15850 | 22    | -71   | -68     | -58        |
| 15851 | 11    | -37   | -36     | -36        |
| 15852 | 11    | -14   | 6       | 6          |
| 15853 | 28    | 38    | 543     | 543        |
| 15854 | 22    | 140   | 553     | 646        |
| 15855 | 88    | 350   | 645     | 646        |
| 15856 | 11    | 403   | 645     | 646        |
| 15857 | 11    | 430   | 645     | 646        |
| 15858 | 11    | 460   | 646     | 646        |
| 15859 | 11    | 494   | 646     | 646        |
| 15860 | 11    | 524   | 646     | 646        |

The producer wrote counter 18,874 at −3 ms and 18,875 at +38 ms. Render samples
were 18,875 at +569 ms and 18,890 at +649 ms. The flush at +38 ms includes
earlier data and cannot be identified with the counter written in the same
millisecond.

## Split-pane check

Use `xdotool key ctrl+shift+d` before starting the clocks. Wait for the second
child, then start both producers from the same start file. Keep the 32 ms
cadence for 75 seconds. Wrap the durable label in green or yellow bold text
(`\x1b[1;32m` or `\x1b[1;33m`, followed by `\x1b[0m`). Minimize after three
seconds, restore after 60 seconds, and compare with a foreground run of
identical geometry. Start sending keys 100 ms after the restore command. Send
six single keys, alternating focus by clicking inside the opposite pane 400 ms
after each key and waiting another 400 ms. Record command start and child read
timestamps individually.

For this synthetic fixture only, compare each buffer row's wrap flag and each
cell's code, width, foreground and background colour modes and values, bold,
italic, dim, underline, blink, inverse, invisible, strikethrough, and overline
flags. Use the xterm buffer API over every row including scrollback. The
fixture is ASCII, so comparing `getCode()` covers the characters here. This
check does not exercise combined characters or split control sequences.

Each pane retained 76 rows of 28 cells, including all 74 durable labels and the
sentinel. Every compared cell and wrap flag matched its foreground counterpart.
Both cursors ended at column 0, row 14, with a base offset of
61. In both restored panes the producer had reached tick 2,001. The first
renders showed 2,002 and 2,001 respectively, after 176 and 168 ms.

The table reports peak outstanding bytes, the largest interval between
successive completions in milliseconds, and all three command-to-child
latencies in milliseconds per pane. The gap includes any producer pauses.

| Run        | Pane   | Completions | Bytes | Gap | Key delays   |
| ---------- | ------ | ----------- | ----- | --- | ------------ |
| Foreground | Green  | 2281        | 96    | 233 | 49, 21, 26   |
| Foreground | Yellow | 2280        | 78    | 243 | 169, 64, 100 |
| Restored   | Green  | 2280        | 70    | 205 | 26, 44, 48   |
| Restored   | Yellow | 2273        | 72    | 238 | 17, 38, 71   |

Neither pane starved in this run. Both received all three keys during continued
output. These are measured maxima at the specified rate. A producer that
indefinitely outpaces parsing has no corresponding bound in the original
middleware. In particular, the 200 KiB batch threshold cannot supply that
guarantee.

## Repeated Codex observations

The first relay run kept the original window size. The first active render
after the return command had no recognizable clock in all ten cases. The next
recognizable reading was 600 in every case. The matcher can report whole
minutes as a multiple of 60. This cannot establish second-by-second progress.
In the visible foreground controls the last recognized sample before the
request was 601. The server's request marker had also changed near the return.

Times are milliseconds. Read and flush are the longest gaps between successive
upstream reads and application flushes respectively. Render and clock are
offsets from the return command to the first active render and the first
recognizable clock. The gap maxima need not coincide.

| Case       | Throttling | Read | Flush | Render | Clock |
| ---------- | ---------- | ---- | ----- | ------ | ----- |
| Foreground | On         | 869  | 904   | 29     | 234   |
| Foreground | Off        | 881  | 906   | 19     | 273   |
| Minimized  | On         | 863  | 893   | 163    | 251   |
| Minimized  | Off        | 853  | 914   | 6      | 280   |
| Covered    | On         | 855  | 888   | 111    | 263   |
| Covered    | Off        | 871  | 908   | 30     | 275   |
| Desktop    | On         | 876  | 907   | 2      | 207   |
| Desktop    | Off        | 869  | 892   | 12     | 293   |
| Tab        | On         | 873  | 915   | 61     | 231   |
| Tab        | Off        | 867  | 899   | 152    | 272   |

### Checking which clock was sampled

Record a timestamp on every POST. A repeat at 1450 × 900 showed two initial
POSTs followed by further requests roughly 300 and 600 seconds later. After the
return command, every matched value in each run was identical, either 602 or
604. A match anywhere on screen can select an old line. The unchanged value
cannot identify a live clock.

For a separate default-throttling repeat set `stream_idle_timeout_ms = 900000`
under `[model_providers.local316]`. Send a server-sent event once per second
with event name `response.in_progress` and data
`{"type":"response.in_progress"}`. Keep the first two requests open. Use the
last match of `/\((?:(\d{1,2})m\s*)?(\d{1,3})s\s*[•·)]/g` on the visible rows.
Sample for nine seconds after restore without sending a key.

The two initial requests remained the only ones. At the original size there
were no matches after return in any of the five cases. After resizing to 1450 ×
900 before hiding, every sample in each case had the same value. The table
gives the entire sequence as value × count, plus first and last render times
after return in milliseconds.

| Case       | Seconds × samples | First | Last |
| ---------- | ----------------- | ----- | ---- |
| Foreground | 31 × 151          | 7     | 9286 |
| Minimized  | 32 × 145          | 424   | 9291 |
| Covered    | 32 × 131          | 498   | 9264 |
| Desktop    | 31 × 177          | 75    | 9167 |
| Tab        | 31 × 168          | 398   | 9248 |

The minimized application aborted with a native `Napi::Error` on exit after
both trace files had been written. The table includes the observed samples. A
shorter foreground check showed the match advancing from 6 through 31 and then
staying at 31 through 101 seconds. Even the control could not establish a live
ten-minute status clock with this workload.

### Numbered messages through the real Codex interface

To obtain an unambiguous counter, use the same local server and relay on the
original build, with throttling enabled and the longer idle timeout. Resize to
1450 × 900, wait eight seconds, and run each case for ten minutes. Replace the
heartbeat with the following events on each connection. In `emit`, send the
event name on the `event:` line and a JSON object with `type` set to that name
and the remaining keyword arguments as fields on the `data:` line. End each
event with a blank line and flush.

```python
emit("response.created", response={"id": "r1", "status": "in_progress", "output": []})
item = {"type": "message", "id": "msg1", "role": "assistant", "status": "in_progress", "content": []}
emit("response.output_item.added", output_index=0, item=item)
for i in range(700):
    emit("response.output_text.delta", item_id="msg1", output_index=0,
         content_index=0, delta=f"Marker{i:04d} end\n\n")
    record(time.time_ns() // 1_000_000, i)
    time.sleep(1)
```

Record only time and ordinal. Use the maximum ordinal emitted by either
connection before the return command as the target. In the render probe retain
the last visible match of `/Marker(\d{4}) end/g` as a number. Collect ten
seconds after return. The working-clock matcher gave no reading during this
streaming workload. The counter measures delivery of synthetic assistant
messages through the Codex TUI independently of that clock.

Each range below gives every distinct reading, in order, without skips or
reversals. First is the delay in milliseconds to the first active render. Read
and flush are the longest gaps in milliseconds as defined above.

| Case       | Target | Readings | First | Read | Flush |
| ---------- | ------ | -------- | ----- | ---- | ----- |
| Foreground | 607    | 607–618  | 25    | 545  | 589   |
| Minimized  | 606    | 606–617  | 125   | 418  | 760   |
| Covered    | 608    | 608–619  | 158   | 714  | 1230  |
| Desktop    | 606    | 606–616  | 34    | 696  | 875   |
| Tab        | 607    | 607–617  | 239   | 559  | 617   |

For example, the minimized case showed 606 at +125 ms, 607 at +311 ms, 608 at
+1,310 ms, and 609 at +2,307 ms. All five first readings met their targets.
During the 1,230 ms gap between flushes under cover the relay recorded two
reads. The producer and terminal can each contribute to delay.

## Measuring recovery with the fix

Switch from the baseline to a clean checkout of the revision containing this
guide and `app/session-output-router.ts`. Record `git rev-parse HEAD`, run
`bun install --frozen-lockfile` and rebuild. Keep the original display, fixture
and controller settings for comparison.

For the automated tab check, run `make build-fast` followed by
`bun run test:e2e:fast` on Linux or macOS with a display. The test in
`test/e2e/terminal-restore.e2e.test.ts` holds an xterm parser callback across a
terminal tab switch and, separately, a visit to Settings. It checks hidden
producer progress, input before release and the first visible counter. The
probe holds the next restore timer for that pane so slow test automation cannot
trigger a timeout reveal. It verifies cancellation on recovery.
`test/unit/terminal-output.test.ts` exercises the timeout path separately. The
timing measurements below use the production scheduler. Playwright emulates
focus, so the test uses real tab shortcuts. On macOS, the launcher selects
`dist/mac-arm64` on Apple silicon and `dist/mac` on Intel processors. Use the
independent window manager procedure above to measure document visibility
changes.

Use the same isolated controller with the following changes. Preserve all
production callbacks. In `app/session-output-router.ts` record the flush before
emitting `session data` and record the token and byte target before emitting
`session output barrier`. Capture validated offsets at `session output ack` in
`app/session-output-router.ts`. Register the diagnostic OSC handler and render
probe on the terminal before attaching the output writer in
`lib/components/term.tsx`. Wrap the instance's `write` to capture completion
time and then call its original callback. Match ordinals within each session
with output plugins disabled. A plugin can turn one batch into several writes,
so in that case correlate parser callbacks by source group instead. The tests in
`test/unit/plugin-output-metadata.test.ts` exercise prefix and fragment
handling with controlled parser callbacks.

At the end of each render dispatch use a microtask to sample the terminal's
eligibility for display, including ancestor opacity.

```js
queueMicrotask(() => {
  const visible = !document.hidden &&
    term.element?.checkVisibility({opacityProperty: true, visibilityProperty: true});
  trace.paint.push([uid, renderTime, counter, Boolean(visible)]);
});
```

Record the counter and render time synchronously in the listener. Only pass
eligible frames to the regression check. Retain the remaining numeric samples
separately to distinguish an invisible catch-up from a parser that skipped
data. Record main-process pause, resume, and restore offset events with the
session ID and timestamp. Use the full cell comparison from the split-pane
check for both the single and split runs.

### Backpressure under a forced stall

Run the split test for 30 seconds with a 12-second minimize. In the first pane
only, insert the OSC at tick 250 and write 1 MiB of NUL bytes before tick 275.
Repeat partial writes until all bytes have been accepted. Measure the write
duration separately. The control runs both producers in the foreground with
identical output. Gap is the longest pause between parser completions.

| Run        | Pane  | Peak bytes | Gap (ms) | Write (ms) | Key delays (ms) |
| ---------- | ----- | ---------- | -------- | ---------- | --------------- |
| Foreground | Burst | 692217     | 198      | 155        | 35, 68, 37      |
| Foreground | Peer  | 56         | 231      | —          | 95, 12, 35      |
| Restored   | Burst | 616699     | 8511     | 7845       | 11, 33, 33      |
| Restored   | Peer  | 87         | 231      | —          | 17, 38, 14      |

The burst session paused 7,384 ms before the restore command. Main captured
offset 618,944 at +45 ms and resumed reading at +150 ms. Its first eligible
frame showed 274 at +169 ms. The child was still producing tick 275 when
restoration began. The peer showed 519 at +172 ms against a target of 514. Both
sets of cells and wrap flags matched their controls, including 29 durable
labels and the sentinel. Both cursors ended at column 0, row 14 with offset 16.
The burst pane delivered 1,057,378 bytes in 666 batches and the peer delivered
8,791 bytes in 895 batches. All batches completed.

These figures show the cost of slowing the child. Even a current display can
show an old counter when a producer blocks. The threshold is a signal to pause
the PTY. It does not impose a 512 KiB limit on process memory.

### Inactive tab under a forced stall

Start with two tabs and select the first before starting the producer. Switch
to the second tab after two seconds and return after 60 seconds. In the OSC
handler at tick 125, test the component's `isActiveRootGroup` flag. If false,
poll it every 10 ms until true, then clear the interval and resolve. Keep the
two-tab control on the first tab. Use the same 150 ms key delay as in the
original runs.

The document stayed visible. The first tab received 1,965 batches. Outstanding
bytes peaked at 18,225. First hidden samples after return included 125, 407,
610, and 970. The first eligible frame showed 2,013 at +800 ms against a target
of 1,989. Input took 423 ms from the command, compared with 29 ms in the
control. This run showed perceptible input delay even though the child received
the key before the first eligible frame. Final cells, cursor, scrollback, and
sentinel matched. During the first second after return, 1,807 parser callbacks
generated 12 cumulative acknowledgements observed by main.
