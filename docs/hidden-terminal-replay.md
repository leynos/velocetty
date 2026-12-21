# Hidden terminal replay investigation

[Issue 316][1] describes a Codex clock racing through old seconds in Vercel
Hyper. The reporting Hyper build, platform, and load are unknown. This
investigation tests the inherited path in Velocetty. It does not establish a
first affected or fixed release.

Ordinary fixture runs did not replay a sequence of historical counters. A long
forced parser stall reproduced the sweep on the original code. A shorter one
did not. The reason for the original Hyper observation remains open.

See [Repeating the hidden terminal measurements](hidden-terminal-probes.md) for
the controller, observation hooks, selected batch records, and additional
split-pane and Codex runs.

In a separate ten-minute repeat with [numbered Codex messages][4], the first
active frame reached the latest marker in every case. The live status clock
could not be identified reliably over the full interval. With the restore fix,
both forced minimize durations and the inactive-tab test passed the no-sweep
check.

## What was measured

The Linux x64 package built with `make build-fast` at
`d4c196c396c20141ac3869fb95782baec3e4791e` identifies itself as Hyper
`4.0.0-canary.5`. It uses Electron 45.2.1, node-pty 1.1.0, and xterm 5.3.0. The
measurements cover this combination only. In particular, xterm 4.19, physical
desktops, macOS occlusion, Wayland, and GPU rendering remain untested.

The host ran Rocky Linux 10.2 with kernel `6.12.0-211.62.1.el10_2.x86_64`. Each
instance used an isolated home and a separate 1600 × 1000 Xvfb display with
Openbox in an Ubuntu 22.04 container. A full-screen opaque X window covered the
terminal in the cover case. The desktop case switched Openbox workspaces. The
tab case opened another terminal and returned to the first. The foreground
control stayed visible. The tests used the default Canvas renderer. No changes
were made to visible-only WebGL allocation.

Two workloads ran in separate instances:

- A local pseudo-terminal (PTY) child overwrote one numbered line every 32 ms,
  wrote a durable line for each elapsed second, and finished with `END316`. It
  kept producing for several seconds after the restore request. A raw input
  read checked that a key reached the child during recovery.
- Codex CLI 0.179.0 ran its real interactive terminal user interface against
  a loopback Responses endpoint. The endpoint accepted a synthetic prompt and
  held the event stream open with one server-sent event comment per second.
  This exercises the working indicator without sending a prompt off-host. It
  does not model a flood of tool results. The clock sample extracted only
  elapsed seconds from the status line.

The package included temporary observation hooks. For the Codex clock and
fault-injection probes the packaged application archive was also unpacked to
edit the renderer bundle. These probes are absent from the shipped code. No
terminal transcripts, keystrokes, or model responses are needed.

## Following one batch before the fix

1. In `app/session.ts`, `DataBatcher` decodes buffer chunks with a streaming
   UTF-8 decoder and starts a 16 ms timer. It flushes before adding a chunk
   that would reach 200 KiB including the UID. This threshold bounds neither an
   oversized chunk nor the sum of unacknowledged writes.
2. At the session data listener in `app/ui/window.ts`, record the session,
   ordinal, wall-clock milliseconds, and UTF-8 payload bytes immediately before
   RPC emission. Exclude the 36-character UID prefix. In
   `lib/bootstrap/renderer-bootstrap.ts`, repeat at receipt before dispatch.
   Match the two ordered streams by session and ordinal and check byte counts.
   This assumes FIFO delivery. Counts alone cannot detect an exchange of two
   equal-length messages.
3. `lib/actions/sessions.ts` dispatches `SESSION_PTY_DATA` from the add-data
   effect. In `lib/store/write-middleware.ts`, capture the receipt index and
   timestamp the completion callback supplied to `term.term.write`. The
   original writes had no acknowledgement. A callback measures parser progress.
4. Subscribe once per terminal to `onRender`. Sample the active buffer at
   `baseY + cursorY` for the synthetic counter and record active-tab state.
   Record focus, blur, document visibility changes, and window minimize and
   restore events separately. A render event samples xterm state. It cannot
   prove which pixels reached a physical display.
5. For each flush, sum payload bytes through that ordinal whose callbacks
   have yet to run. Count same-millisecond completions as outstanding for a
   conservative estimate. The longest flush-to-callback interval measures the
   oldest pending age. Record the two component maxima separately. They can
   come from different batches. Compare against timestamps immediately after
   the child's writes to distinguish a producer stall.

The renderer chooses Canvas or WebGL in `Term.syncRendererForVisibility` in
`lib/components/term.tsx`. Its active root, element bounds, and hit test cannot
measure parser progress. [Electron's visibility guidance][2] also distinguishes
a window's visibility from focus. Record the events on each target platform
instead of inferring them from the window operation.

### Which timer ran?

In [xterm 5.3.0's write buffer][3], an empty queue normally schedules a timer.
The first write after user input can parse immediately. After roughly 12 ms of
work, remaining data can move to another timer slice.

In a separate one-minute minimize probe, wrap the renderer global `setTimeout`,
forwarding the original arguments, and tag calls made inside `term.write`.
Record the scheduling visibility and time to callback entry. The global was
native and differed from `require('timers').setTimeout`. All 1,077 calls
scheduled while hidden omitted the delay argument. Median delay was 0 ms at
millisecond resolution, the 95th percentile was 2 ms, and the maximum was 65
ms. This probe measures initial scheduling, excluding continuations scheduled
outside the write call. It gives no evidence of a sustained timer stall under
this load.

## Repeat the synthetic run

Save this Python 3 fixture as `clock.py` and launch it as the sole process in a
fresh test PTY with `python3 clock.py 60` or `python3 clock.py 600`. Use a
fresh writable working directory for each run. The fixture uses the Unix raw
terminal API. Keep the PTY open after the sentinel to inspect the buffer. Use
an external controller to hide after two seconds, restore after the selected
interval, and send a single key during recovery. The fixture saves `writes` and
`first_input` in `clock.json`. Pass these to `check_restore` as `writes` and
`key_received` respectively. A null input time means the key was not observed.

```python
import json
import os
import select
import sys
import time
import tty

seconds = int(sys.argv[1])
tty.setraw(0)
start = time.monotonic()
previous = 0
writes = []
first_input = None
for tick in range((seconds + 6) * 1000 // 32):
    time.sleep(max(0, start + tick * 0.032 - time.monotonic()))
    second = tick * 32 // 1000
    data = "\r\x1b[2K"
    if second > previous:
        data += f"D{second}\r\n"
        previous = second
    os.write(1, (data + f"C{tick}").encode())
    writes.append(time.time_ns() // 1_000_000)
    if select.select([0], [], [], 0)[0]:
        os.read(0, 100)
        if first_input is None:
            first_input = time.time_ns() // 1_000_000
os.write(1, b"\r\x1b[2KEND316\r\n")
with open("clock.json", "x", encoding="utf-8") as trace:
    json.dump({"writes": writes, "first_input": first_input}, trace)
time.sleep(30)
```

## Trace results before the fix

Each row is a single run. Instances ran concurrently on a busy shared host. The
repeated ten-minute Codex group used staggered starts and lower process
priority after the original group exited with status 143. Tab trials that
failed to reactivate the fixture were discarded, including one that aborted
with a native `Napi::Error` on exit. The tables use verified returns to the
original tab. These are diagnostic samples, unsuitable for estimating a
population percentile, power consumption, or a causal speed-up.

- The case lists the window operation (Front for foreground and Min for
  minimized), seconds, and background throttling (`on` by default, `off` via
  `webContents.setBackgroundThrottling(false)`).
- CPU is mean percentage of one logical CPU. RSS is peak sampled resident
  memory in MiB. Both use the Electron process and descendants observed via
  Linux `/proc` at roughly two-second intervals during the selected state. RSS
  double-counts shared pages and includes in-memory probe arrays.
- Bytes, age, IPC, and parse are maxima for batches flushed during the
  interval. Age ends at callback completion. IPC ends at renderer receipt and
  includes transport and dispatch to the listener. Parse spans receipt through
  callback, including middleware and scheduling. All times are in milliseconds.
  Wall-clock resolution limits short measurements.
- Gap is the longest interval between fixture writes or, for Codex, between
  PTY flushes. The latter is a proxy for continued output. It cannot separate
  child scheduling from batching. A late fixture write can be followed by
  several closely spaced writes as the producer catches up.
- Restore starts immediately before the window-manager command or tab input.
  It ends at the first active render meeting the fixture target, or the first
  active Codex render. The foreground equivalent uses a no-op. For Codex, check
  the clock sequence separately. Live Codex output can leave an incomplete tail
  when the main and renderer traces are collected in succession after the
  observation interval.

### Synthetic clock

| Case            | CPU % | RSS | Bytes | Age | IPC | Parse | Gap | Restore |
| --------------- | ----- | --- | ----- | --- | --- | ----- | --- | ------- |
| Front 60 on     | 9.0   | 481 | 86    | 257 | 255 | 75    | 157 | 10      |
| Front 60 off    | 9.4   | 482 | 185   | 344 | 343 | 87    | 634 | 9       |
| Min 60 on       | 2.5   | 480 | 63    | 194 | 175 | 183   | 132 | 33      |
| Min 60 off      | 10.0  | 484 | 81    | 272 | 272 | 66    | 152 | 18      |
| Covered 60 on   | 2.5   | 480 | 72    | 53  | 53  | 11    | 164 | 16      |
| Covered 60 off  | 9.2   | 481 | 131   | 435 | 435 | 62    | 245 | 4       |
| Desktop 60 on   | 9.5   | 482 | 81    | 217 | 216 | 38    | 143 | 5       |
| Desktop 60 off  | 9.2   | 480 | 81    | 267 | 233 | 105   | 255 | 29      |
| Tab 60 on       | 4.6   | 486 | 48    | 120 | 90  | 45    | 71  | 148     |
| Tab 60 off      | 4.7   | 489 | 40    | 119 | 116 | 49    | 86  | 149     |
| Front 600 on    | 10.5  | 480 | 187   | 508 | 420 | 290   | 343 | 41      |
| Front 600 off   | 10.6  | 472 | 292   | 408 | 395 | 262   | 253 | 47      |
| Min 600 on      | 2.6   | 478 | 176   | 243 | 243 | 141   | 371 | 569     |
| Min 600 off     | 10.4  | 484 | 292   | 644 | 636 | 321   | 305 | 33      |
| Covered 600 on  | 2.7   | 479 | 121   | 296 | 295 | 101   | 305 | 353     |
| Covered 600 off | 10.5  | 479 | 193   | 532 | 447 | 390   | 190 | 23      |
| Desktop 600 on  | 10.5  | 482 | 198   | 557 | 517 | 367   | 288 | 14      |
| Desktop 600 off | 10.5  | 482 | 292   | 611 | 611 | 327   | 265 | 38      |
| Tab 600 on      | 4.7   | 488 | 256   | 826 | 790 | 223   | 327 | 826     |
| Tab 600 off     | 4.7   | 485 | 230   | 730 | 708 | 262   | 396 | 245     |

### Codex working indicator

| Case            | CPU % | RSS | Bytes | Age  | IPC  | Parse | Gap  | Restore |
| --------------- | ----- | --- | ----- | ---- | ---- | ----- | ---- | ------- |
| Front 60 on     | 11.0  | 649 | 826   | 11   | 11   | 5     | 75   | 17      |
| Front 60 off    | 11.1  | 645 | 826   | 19   | 18   | 4     | 53   | 14      |
| Min 60 on       | 4.9   | 646 | 903   | 9    | 7    | 4     | 65   | 25      |
| Min 60 off      | 11.2  | 642 | 904   | 13   | 11   | 8     | 49   | 41      |
| Covered 60 on   | 4.8   | 644 | 1019  | 13   | 10   | 5     | 57   | 57      |
| Covered 60 off  | 11.2  | 645 | 1060  | 15   | 15   | 6     | 51   | 27      |
| Desktop 60 on   | 11.3  | 644 | 880   | 46   | 41   | 13    | 47   | 33      |
| Desktop 60 off  | 11.3  | 646 | 910   | 6    | 5    | 4     | 65   | 41      |
| Tab 60 on       | 10.8  | 660 | 1422  | 244  | 243  | 43    | 179  | 150     |
| Tab 60 off      | 10.8  | 660 | 1577  | 319  | 315  | 67    | 224  | 68      |
| Front 600 on    | 9.5   | 644 | 2122  | 1679 | 1679 | 661   | 829  | 95      |
| Front 600 off   | 9.5   | 559 | 4879  | 2184 | 1408 | 1244  | 900  | 21      |
| Min 600 on      | 5.4   | 634 | 2182  | 1136 | 1100 | 674   | 745  | 1322    |
| Min 600 off     | 9.6   | 555 | 2556  | 1980 | 1879 | 555   | 728  | 18      |
| Covered 600 on  | 5.3   | 600 | 2472  | 1245 | 1156 | 494   | 1377 | 1764    |
| Covered 600 off | 9.5   | 527 | 6310  | 3174 | 1783 | 1471  | 848  | 25      |
| Desktop 600 on  | 9.6   | 597 | 4427  | 1669 | 1591 | 604   | 903  | 38      |
| Desktop 600 off | 9.6   | 536 | 2444  | 1927 | 1306 | 964   | 1307 | 179     |
| Tab 600 on      | 13.0  | 653 | 3743  | 1303 | 1155 | 449   | 622  | 342     |
| Tab 600 off     | 12.6  | 656 | 3121  | 1032 | 1030 | 402   | 570  | 472     |

### Interpretation

With throttling enabled, minimizing and covering produced a transition to
`hidden` and back to `visible`. Switching desktop lost focus while the page
remained visible. Changing terminal tab left the page visible. With throttling
disabled, the page stayed visible even when minimized or covered.

For example, after ten minutes minimized with throttling enabled, Electron
reported restore at +115 ms. The page regained focus at +475 ms and became
visible at +546 ms. One batch flushed at +38 ms reached the listener at +543 ms
and completed in that same millisecond. The first render at +569 ms showed
18,875 against a restore target of 18,874. The producer had already reached
18,891. A render can clear the restore target and still lag ongoing output. In
this example most of the delay preceded parsing. The trace cannot separate IPC
queuing from other work on the renderer thread.

The synthetic grid comparison used a rolling 32-bit digest of all text rows
joined with line feeds after trimming trailing spaces per row. It does not
cover cell attributes. Every ordinary fixture run retained the sentinel and the
complete ordered sequence of 65 or 605 durable lines. The cursor ended at
column zero and row 14 with scrollback offsets 52 and 592 respectively. With
two tabs the header reduced the height by two rows. Row 12 with offsets 54 and
594 matched a two-tab foreground control.

A key was sent after a nominal 150 ms delay following the restore action. The
child read it during continued production, 171–300 ms from the request in
one-minute trials and 241–727 ms in ten-minute trials. These include the
deliberate wait, command overhead, and input polling at the next tick. They
establish progress but leave room for perceptible input delay. During the
ten-minute tab tests, the other tab echoed a single byte. It rendered 237 ms
after the key command began with throttling on and 103 ms with it off. This
samples one competing session and does not guarantee fairness.

The additional two-tab foreground control supplied only the geometry
comparison. Its ten-minute key did not register before the fixture ended. The
input ranges above cover the table rows only. Neither those ranges nor the
forced test demonstrate consistently prompt input.

The one-minute Codex runs resumed at 63–65 seconds and showed 68–70 seconds
roughly five seconds later. After ten minutes, the matcher for seconds followed
by a separator missed the first restored status line in every case. It later
sampled 619 seconds under default cover, but there is no continuous ten-minute
restore clock trace. First-render times alone cannot rule out a sweep. With
default throttling there were zero xterm render events during the minimized and
covered intervals, despite continuing callbacks. Under load both receipt and
completion also lagged in foreground controls. The largest age in the Codex
table occurred with throttling off.

## Delayed-parser regression case

The following positive control isolates the proposed mechanism. Use a
disposable diagnostic build only. Before the first write, register this handler
once on the fixture's xterm instance. At tick 125, immediately after the erase
sequence, append `"\x1b]316;wait\x07"` to `data` in the fixture. Minimize at
two seconds and confirm the document is hidden at four seconds. The
asynchronous operating system command (OSC) handler then suspends parsing while
subsequent PTY batches continue to arrive.

```js
term.parser.registerOscHandler(316, () => {
  if (!document.hidden) return true;
  return new Promise(resolve => {
    document.addEventListener('visibilitychange', () => resolve(true), {once: true});
  });
});
```

At restore, freeze the target counter at the latest tick already written. Check
that the first current render reaches or exceeds that target without painting
successive historical counters. Keep writing after restore and send a key
before the sentinel. Check the final text, cursor, and durable lines against
the foreground run. Bound the test externally and close the test session on
timeout. Waiting for an empty queue would make this test depend on the producer
stopping.

The following Python check ran over the captured traces. Supply millisecond
timestamps, active-pane render pairs (time, counter), and equal-geometry final
and control tuples (cursor column, cursor row, scrollback offset, durable
sequence, sentinel presence, text digest). One stale counter can be a repaint
of the pre-hide frame. Advancing through multiple stale values before the
restore target is a sweep. Inspect latency separately, since accepting input
before the last write alone gives no responsiveness bound.

```python
def check_restore(writes, restore, renders, key_received, final, control):
    target = max(i for i, t in enumerate(writes) if t <= restore)
    assert target < len(writes) - 1, "production stopped at restore"
    history = set()
    for timestamp, counter in renders:
        if timestamp < restore or counter is None:
            continue
        if counter >= target:
            break
        history.add(counter)
    else:
        raise AssertionError("no current render")
    assert len(history) <= 1, "replayed multiple historical counters"
    assert key_received is not None, "no input observed"
    assert restore <= key_received < writes[-1], "input missed live production"
    assert final == control, "buffer or cursor diverged"
    return timestamp - restore
```

### Short stall across restore

For a passing regression case, move the OSC insertion from tick 125 to tick
1,875. Keep the one-minute minimize. This starts the pause 60 seconds after the
producer starts, roughly two seconds before the scheduled restore. Send the key
50 ms after issuing the return command and timestamp it immediately before
invoking `xdotool`. Check the first current render and the input time with
`check_restore` and compare against the ordinary one-minute foreground control.

In this run, receipt-to-completion peaked at 3,174 ms and outstanding data at
1,031 bytes. The first active render, 269 ms after the request, showed 1,967
against a target of 1,966. The next showed 1,974 at +279 ms. The child read the
key at +270 ms, 183 ms after the key command began, while output continued. The
final tuple matched the foreground control. The check passed. This observed
input latency is not a guaranteed response time.

### Long stall across restore

**The early insertion at tick 125 failed the original no-sweep check.** With a
one-minute minimize, receipt lag peaked at 359 ms, receipt-to-completion at
59,603 ms, and outstanding payload at 18,050 bytes. The first render was 1,746
ticks behind the producer. The child received input 426 ms after the restore
request. The following samples show why a final screenshot alone misses the
symptom.

| Milliseconds from restore | 389 | 430 | 483 | 534 | 579  | 606  |
| ------------------------- | --- | --- | --- | --- | ---- | ---- |
| Rendered counter          | 252 | 436 | 469 | 771 | 1703 | 2002 |

The sentinel, all 65 durable rows, final cursor, and text digest matched the
foreground control. The handler deliberately creates a dependency on visibility
that normal output lacks. This establishes that delayed parsing can cause a
sweep. It does not identify a natural source of such a delay.

## Recovery after the fix

Repeat the early stall with the [modified observation hooks][5]. Minimize after
1.5 seconds to leave time for the window manager before tick
125. Start the key command 50 ms after issuing the return command and collect
seven seconds later. The table uses the earlier CPU and RSS definitions. Bytes
and age now cover the whole run, including recovery. Key is the delay from the
start of the key command to the child's read. Restore, age, and key use
milliseconds.

| Case      | CPU % | RSS | Bytes  | Age    | Restore | Key | Target | First visible |
| --------- | ----- | --- | ------ | ------ | ------- | --- | ------ | ------------- |
| Front 60  | 11.2  | 411 | 162    | 541    | 17      | 36  | 1944   | 1944          |
| Min 60    | 3.0   | 464 | 17880  | 59019  | 250     | 126 | 1967   | 1973          |
| Front 600 | 11.6  | 270 | 132    | 363    | 24      | 120 | 18826  | 18826         |
| Min 600   | 2.7   | 283 | 198844 | 599553 | 597     | 214 | 18854  | 18872         |

All four cases passed. The first visible sample is the first eligible xterm
render after the request. The document became visible at +68 and +89 ms in the
two minimized runs. In the first, the terminal surface remained transparent for
counters 469 and 1,078. Main had captured offset 18,907 at +86 ms. In the
second, main captured offset 199,849 at +122 ms. Counters 305, 474, 828, 4,023,
and 8,064 were among the intermediate samples hidden before the first eligible
frame. Both children read the key before that frame. Both final cell arrays,
wrap flags, cursors, and scrollback matched the corresponding foreground
controls. The renderer completed all 1,868 and 17,877 batches respectively.

An earlier build sent a separate acknowledgement for each callback. One
ten-minute recovery showed 16,544 completions in the first second and a 2,703
ms gap between successive PTY flushes. Another showed a gap of only 139 ms. The
fix sends the latest cumulative acknowledgement per synchronous parser slice.
The ten-minute run above recorded 17,722 completions and 20 acknowledgements in
the first second. The longest gap between post-return flushes was 133 ms. These
observations establish a reduction in message count. They do not isolate the
cause of the long gap on a shared host.

See the
[developer guide](developers-guide.md#terminal-output-during-hide-and-restore)
for the two-second recovery timeout and the limits of PTY backpressure. The
[split and tab measurements][6] include child write stalls and peer input
timings.

After the session refactor, the one-minute minimized check passed again. The
first eligible frame showed 1,950 at +109 ms against a target of 1,947. The key
reached the child 47 ms after the command. The 1,997 batches covered all 19,850
payload bytes including the sentinel.

A further packaged run during the output router refactor repeated both
minimized cases. After one minute the first eligible counter was 1,937 against
a target of 1,934 at +129 ms. The child read the key in 38 ms. After ten
minutes the hidden counters included 1,073, 6,344 and 14,459. The first
eligible counter was 18,827 against a target of 18,817 at +358 ms. The child
read the key in 237 ms. Hidden CPU and peak RSS were 2.0% and 354 MiB for one
minute and 1.8% and 263 MiB for ten minutes. Both final buffers and cursors
matched the respective foreground controls.

## Decision

Keep Electron’s default throttling and xterm’s parser scheduler. Disabling
background throttling changed page visibility and allowed rendering to continue
in minimized windows. The measurements do not justify that CPU cost. Reproduce
on the reporting platform and obtain its exact Hyper, Electron, and xterm
versions before attributing the original report to a specific release.

If receipt falls behind flush, inspect IPC delivery. If receipt remains current
but completions fall behind, inspect parser scheduling and slow escape
handlers. If completions stay current, check invalidation and presentation
first. A growing producer gap instead calls for checking child scheduling and
PTY backpressure.

The controlled failure justifies protecting restore even though the trigger in
Hyper remains unknown. Preserve ordered parsing, hide intermediate frames
through a fixed per-session restore target, and apply backpressure to each
producer separately. Dropping historical bytes can alter cursor movement, split
UTF-8, escape sequences, scrollback, and terminal queries.

[1]:
  https://github.com/leynos/velocetty/issues/316

[2]:
  https://www.electronjs.org/docs/latest/api/browser-window#page-visibility

[3]:
  https://github.com/xtermjs/xterm.js/blob/5.3.0/src/common/input/WriteBuffer.ts

[4]:
  hidden-terminal-probes.md#numbered-messages-through-the-real-codex-interface

[5]:
  hidden-terminal-probes.md#measuring-recovery-with-the-fix

[6]:
  hidden-terminal-probes.md#backpressure-under-a-forced-stall
