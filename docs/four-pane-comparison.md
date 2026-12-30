# Four-pane packaged comparison

Run this test only with a disposable local profile and reviewed fixtures. The
runner starts Bash and records the visible terminal text and screenshots. Do
not use a real working session. Evidence belongs in an expiring scratch task.
Keep all compiled binaries in their respective worktrees.

## Reproduce on Linux

Use the pinned recap generator from #422 and the graphics fixtures and build
recipes from #354. Set `RECAP` and `GRAPHICS` to their absolute worktree paths,
`DATA` to the `Notcurses` data directory and `BAUD_DIR` to a fresh directory
inside the evidence task. Run the following once to prepare the scripts. Keep
these variables exported for the Electron process. Ensure Bun is on the path.
Record SHA-256 digests of the wrappers, executable, packaged `app.asar` and
fixture sources before each run. Use the same digests across paired runs except
for the package under test.

```bash
mkdir "$BAUD_DIR"
cat >"$BAUD_DIR/recap.ts" <<EOF_RECAP
import {recap} from "$RECAP/test/replay/recap/frames.ts"
const frames = recap()
for (let i = 0; ; i++) {
  const frame = frames[i % frames.length]
  process.stdout.write(frame.start + frame.end)
  await Bun.sleep(66)
}
EOF_RECAP
cat >"$BAUD_DIR/recap.sh" <<'EOF_REPLAY'
exec bun "$BAUD_DIR/recap.ts"
EOF_REPLAY
cat >"$BAUD_DIR/notcurses.sh" <<'EOF_BOX'
export TERM=xterm-256color LD_LIBRARY_PATH="$GRAPHICS/target/notcurses"
while "$LD_LIBRARY_PATH/notcurses-demo" -k -c -d 6 -p "$DATA" b; do sleep 0.2; done
EOF_BOX
cat >"$BAUD_DIR/chafa.sh" <<'EOF_ZOOM'
exec bun "$GRAPHICS/test/replay/graphics/play.ts" chafa --duration=1900
EOF_ZOOM
cat >"$BAUD_DIR/dashboard.sh" <<'EOF_DASH'
exec "$GRAPHICS/target/external-tachyonfx/release/effect-registry"
EOF_DASH
```

Use a dedicated Xvfb display at 1920×1440, 24-bit colour, with IceWM running.
Set `PACKAGE` to the unpacked executable and `OUT` to a new evidence path. Use
the same runner for each package. Allow startup and recovery time beyond the
1800 seconds. Run the four packages sequentially.

```bash
export LIBGL_ALWAYS_SOFTWARE=1
bun test/replay/four-pane/run.ts "$PACKAGE" "$OUT" gpu-off 1800
```

Substitute 0 seconds for a bounded sentinel smoke, 12 seconds for one or two
interaction samples, or 70 seconds for two scheduled transitions on a
responsive host. Use `swiftshader` for software WebGL. The harness disables the
Chromium sandbox for this isolated test. It uses a private React fibre to
locate each xterm instance. A missing instance invalidates the run. Update
notifications and automatic plug-in updates are disabled in the disposable
profile to keep overlays out of the captures.

## How to read the recordings

The startup checks send a distinct sentinel through each PTY, open three more
tabs and check the original four buffers on return. The runner then launches
the recap, Chafa, `Ratatui` and `Notcurses`. Timing starts after all four
workload markers appear in their respective panes. The dashboard receives 1, 2
and 3 in rotation at ten-second intervals. Every sixth sample rotates focus,
drags the divider, alternates zoom and background settings, minimizes and
restores the window and replaces a split in an auxiliary tab. Compare
`transition.before` with the resulting font sizes, backgrounds, device pixel
ratios and add-on flags in `state`. The recorded global context count excludes
lost contexts. These snapshots can miss transient peaks.

The default Electron test lane runs `four-pane-glyph.e2e.test.ts` against a
mounted xterm. It compares Canvas pixels and competing glyphs, checks invalid
markers and missing fonts, and rejects constant and wrong-width controls. The
probe in `page-port.ts` types the mounted terminal, generation registry and
optional meter. The runner removes both readers after recovery or failure.

The Playwright transition commands and restore viewport wait in
`workload-ui.ts` rely on the packaged runs below. Their `samples.jsonl` records
contain each `transition`, `paneReturnToViewportMs` and returned `state`. The
`events.json` and `first-incomplete-restore/metadata.json` artefacts capture
launch and failed restore paths. The timed loop in `schedule.ts` is exercised
by these same runs. Unit tests cover its deadline, marker policy and evidence
boundaries. Live-run evidence remains required for window movement, focus and
captured rasters.

The revised runner starts at most 180 samples in 1,800 seconds. A timer waking
fractionally early at the deadline cannot start an extra transition. Late
samples retain their elapsed times and can bunch up after a stall. Recovery
quits the dashboard, interrupts each job and sends four fresh shell sentinels.
Lost shells, ineffective drags, failed minimization, unknown pane renderers and
excess sampled contexts fail the run. Inspect `events.json` and `samples.jsonl`
for missing observations even on a completed run. Each sampled interval also
counts the bytes submitted to each pane's xterm.js parser. If a pane has no
output in the sampled intervals for 30 seconds, the runner reports it as
stalled and fails, even if its shell remains responsive. The renderer tracks
the longest silence between non-empty writes and the gap since the most recent
write as `peakIdleMs`. A new write after a long silence cannot hide the stall.
Each pane copies and resets its interval counters in one renderer operation.
Pending bytes and the time of the last write carry over. The four panes may
finish at different times.

For the first sample that remains incomplete after retries, inspect
`first-incomplete-checkpoint/metadata.json` alongside the before and after
images for each pane and attempt. The metadata includes the interaction,
dashboard progress and retry results. Later failures leave this first set
intact. Schema version 3 records a null path for each missing frame, retaining
the pane index, state and failure evidence even when no probes were ready.
Available frames on either side and subsequent retries remain inspectable. As
in version 2, the dashboard paths are relative to the metadata file and point
to the actual input crops. The pane pairs record the separate workload checks.
Historical runs predate this capture.

Measurement begins after all four workload markers appear. Outstanding parser
bytes carry over from startup. Their callbacks release those bytes without
adding startup latency to the measured interval. A stall triggers a shell
recovery attempt before the runner reports the original failure.

The historical runs below used separate reads and resets. A write, callback or
frame between them could be missed. The earlier progress check used the sample
time, so a long interval with output could mask a stall. The recorded
measurements have not been adjusted for either limitation.

Each sample records the visible workload-marker check in `stateMarkers`, with
the missing workload names when a marker is absent. A transient marker miss
does not stop the timed schedule: later samples and the final observation are
still collected, then shell recovery runs before the command fails. The final
observation has its own marker record and is also included in
`incompleteSamples` when incomplete. The four-pane structure, renderer,
continuity, transition and presentation checks remain required throughout.

### Verify selected glyphs after restore

The current diagnostic uses an 1880 by 1400 window and a 14-pixel terminal
font. Use a 1920 by 1440 Xvfb screen. Earlier runs used a 1640 by 1220 window
and a 10-pixel font. A small font made adjacent strokes hard to distinguish,
and one screen extended beyond the captured window. Keep these measurements
separate from the earlier performance series.

At startup and after switching back, compare each pane's numbered sentinel with
a Canvas reference. After a workload restore, check the recap scene caption,
Notcurses title, Chafa label and dashboard title before sending the next key.
The recap quadrants all rotate every 66 milliseconds. The caption persists for
eight frames, so a capture can check the same characters before and after
reading the screen. The separate progress test still checks the quadrants. A
changed marker permits up to three further observations. A scored mismatch does
not. The report retains superseded observations.

For the first incomplete restore, inspect
`first-incomplete-restore/metadata.json`. Each attempt records the pane state,
glyph results and the exact PNG crops available for comparison. Match each pane
in `selectedPanes` to its frame in that attempt. A retry for another pane can
show a later image. A failure before capture leaves no image for that attempt.
The subsequent interaction has its own failure record.

The reference uses the configured font, weight and style with Chromium's
ideographic baseline. Compare normalized foreground masks with a provisional
minimum score of 0.78. Allow up to two pixels vertically and one horizontally,
including half-pixel horizontal positions. Count displaced ink in the norm and
reject a match if a competing digit or similar letter scores as well. A blank
cell must remain blank. This samples the selected characters only. It cannot
establish that every cell is current or measure physical scan-out.

On 29 December, four 25-second diagnostic runs used software rendering on Ibara
under WSL2 and Xvfb. All four builds passed their selected restore glyph
checks. Both DOM runs completed all three interactions. Both Canvas runs
recorded incomplete dashboard progress on both interactions and an incomplete
Notcurses observation on the first. These failures also occurred on the 5.3
baseline. The runs do not establish a migration regression or satisfy the
30-minute qualification requirement.

### Check the presentation separately

The revised runner crops the four visible pane wrappers from a single Electron
content capture. It converts the CSS edges using the current browser zoom and
insets one CSS pixel to exclude border rounding. This avoids including adjacent
panes after zoom and avoids recording the portion of a backing canvas beyond
its visible splitter. Compare the initial, restored, periodic, final and
recovery PNG files with their SHA-256 digests and pane buffers. Look for early
shell prompts, blank or frozen images and lost writes. Keep the first failing
sample, its four crops, the corresponding key and the preceding sample as a
compact reproduction.

Each soak sample also checks a changing content witness in every pane against
the independent `xterm-screen` capture. The recap block glyphs, Notcurses box
timer, Chafa frame label and dashboard progress glyphs identify cells in their
own terminal buffers. The runner compares the before and after buffer cells
with those same raster cells. The recorded runs checked for material pixel
changes in all four panes. Only the recap, Notcurses and Chafa checks also
required visible ink. The dashboard check could accept a change to a blank
cell. Neither check established that the new pixels depicted the expected
glyph. The recorded restore time measures viewport return. It cannot establish
when the terminal displayed the latest output.

The three non-dashboard witnesses use a 2.5-second polling budget after the
dashboard input. Each retry compares a new pair of consecutive captures so that
a timer restarting between demos can become visible again. The runner retains
the first complete verified pair for each pane within that input sample's retry
window. Different panes may be verified on different attempts, so the evidence
does not claim that all four panes painted at the same instant. Each retained
checkpoint records its attempt number, elapsed time, terminal UID and mount
generation, and before/after screen-frame SHA-256 digests. Retries only read
and capture; they do not send another input. The runner never combines cells or
deltas from separate pairs. Every pane's UID and mount generation must remain
stable from before the input through the last retry; a change makes the sample
incomplete. A capture already in progress may finish after the polling
deadline. Inspect `rasterAttempts` for elapsed times, missing pane indices and
identity failures. Sampling can delay later interactions and cause them to
bunch.

An incomplete presentation is recorded in `incompleteSamples`. The runner
continues collecting evidence and tries to recover the shells before failing
the command. This preserves later observations when a brief slide is missed.
The run cannot pass with any incomplete sample.

The original `inputToTwoFrames` timer remains available as a proxy. The new
`presentation` distribution measures the elapsed time from sending the key
through capture of the dashboard status animation. On the pinned registry the
key starts a 300 ms slide on row nine (zero-based). After two animation frames,
the probe checks successive parser and raster pairs for up to 900 ms from the
keypress. A partial paint triggers another capture after 15 ms. Each attempt
uses the same resting reference and a fresh parser reading. Every expected cell
must change in one capture. `response.attempts` records the elapsed time and
result of each capture, including unsuccessful attempts. The probe retains the
left 80% of that row as `input-N-before.png` and `input-N-after.png`. The
parser identifies the exact progress-glyph cells; the capture is then decoded
independently and compared cell by cell. Each expected glyph cell must have at
least four pixels, covering at least 4% of its area, with a material RGB change
from the before capture. Changes elsewhere in the crop do not count.
`response.progressEvidence` records the parser's expected cells and the cells
confirmed by the raster check. The sample also requires stable geometry and a
resting-to-sliding parser transition. Missed responses remain `null` and
increment `unobserved`. Inspect both crops. This is an application capture
upper bound including automation overhead. It cannot measure physical scan-out
or prove what a user perceived. A missing observation is insufficient evidence
of either success or dropped input.

At every recorded sample, each pane's visible xterm buffer must still contain
its expected workload marker, and each changed witness cell must be confirmed
in that pane's own retained raster pair within the same input sample. The
dashboard progress response must also pass its existing parser-to-raster check.
A marker without matching pixel evidence is incomplete and fails the run.
Buffer-marker misses are recorded separately in `stateMarkers`; a miss does not
interrupt the schedule and is reported as a failed run after recovery.

### Interpret the counters

The event with `duration` stores nearest-rank p50, p95 and p99 alongside sample
counts. `summary` aggregates each interval's frame and parser p95s. Those are
distributions of interval p95s. The raw intervals include window transitions.
`paneReturnToViewportMs` starts when the runner presses Control+1 and stops
when all four original pane hosts have bounding boxes with non-negative
x-coordinates. The historical measurements below checked only the first pane.
Neither timer establishes when current output appeared. Parser callback latency
runs from submitting bytes to xterm.js through its write callback.
`parserPeakPendingBytes` is the largest outstanding byte count for that parser
in an interval. The per-pane `bytesSubmitted` field counts bytes passed to
`Terminal.write` during that interval. `mainProcessPendingBatchBytes` counts
decoded main-process PTY bytes awaiting flush across mounted sessions,
excluding session identifiers. These counters do not include kernel or IPC
queues and do not measure total PTY backlog.

`residentKiB` samples Linux process RSS from `/proc`. `workingSetKiB` uses
Electron process metrics. Each sum can double count shared pages. Missing
process readings exclude the interval from the corresponding distribution.
Main-process and renderer V8 heap readings are bytes. The renderer reading uses
the Chromium debugging protocol. For #322 and #317, retain the separate #316
hidden-window evidence and the three paired idle repetitions required by
[the baseline](baud-to-the-bone-baseline.md). Short controls cannot satisfy the
20% performance rule.

## Packaged results, 26–27 December 2026

**Hold release.** The nominated WSL2 Linux x64 host had 32 logical CPUs. All
four staged Electron 45.2.1 packages used software rendering with GPU
acceleration disabled. The build labels below refer to the terminal version and
fallback, with #405 supplying the original 5.3 package. The application window
was 1640×1220. Each run used the same scripts above with the box demo from
`Notcurses`, the synthetic recap, Chafa zoom and the interactive `TachyonFX`
effect registry. The box demo avoids the greater load of the full demo
sequence. An earlier small-window control exited before rendering because
`Notcurses` requires at least 76 columns and 24 rows.

Times are milliseconds except for the duration column. Each input and pane
return-to-viewport cell gives p50 / p95 / p99 using nearest rank. The frame
column is the median of interval p95s. Load gives the median and maximum
one-minute host load. The first three launches started on 26 December, the last
on 27 December.

| Package         | Start UTC | Seconds | Load        | Samples | Input                  | Frame | Viewport returns | Viewport return (ms) |
| --------------- | --------- | ------- | ----------- | ------- | ---------------------- | ----- | ---------------- | -------------------- |
| 5.3 Canvas #405 | 21:17     | 1807.8  | 31.8 / 64.7 | 169     | 39.7 / 1124.7 / 1948.6 | 433.4 | 29               | 1447 / 4464 / 6066   |
| 5.5 Canvas #418 | 23:11     | 1818.1  | 26.8 / 36.2 | 181     | 37.0 / 1752.8 / 2379.5 | 366.7 | 31               | 1429 / 4134 / 6558   |
| 5.5 DOM #423    | 23:45     | 1805.8  | 21.4 / 37.5 | 181     | 35.8 / 69.7 / 113.8    | 33.3  | 31               | 98 / 281 / 381       |
| 6.0 DOM #434    | 00:22     | 1803.7  | 17.2 / 33.7 | 181     | 35.9 / 69.4 / 103.7    | 33.3  | 31               | 99 / 144 / 270       |

Parser figures are median non-empty interval p95s in milliseconds, in recap,
`Notcurses`, Chafa and dashboard order. Peak pending bytes are the largest
single-pane high-water mark. Memory figures are p95 in MiB.

| Package | Parser                     | Parser peak pending bytes | Summed working set | Main heap |
| ------- | -------------------------- | ------------------------- | ------------------ | --------- |
| #405    | 16.6 / 17.6 / 427.7 / 15.4 | 551028                    | 1208.6             | 24.6      |
| #418    | 12.5 / 13.7 / 58.1 / 12.2  | 556773                    | 1209.9             | 24.4      |
| #423    | 1.0 / 2.2 / 1.9 / 0.9      | 128752                    | 944.3              | 24.7      |
| #434    | 1.2 / 2.1 / 1.6 / 1.0      | 333585                    | 1049.1             | 23.8      |

All 122 transitions changed the divider value and confirmed minimization. All
16 recovery sentinels returned. The observed fallback stayed constant within
each run with zero live WebGL contexts. All 488 periodic pane crops matched
their stored SHA-256 digests and had more than two colours. A later replay
exposed a coordinate error in the original Playwright crops. After zoom, a
dashboard capture included adjacent panes. The historical hashes establish file
integrity only. Per-pane presentation needs a repeat with the revised Electron
capture. There was no lost sentinel or excess context to identify a first bad
checkpoint. Reproduce the startup and return checks with the zero-second
command. Use 70 seconds for two scheduled transitions on a responsive host.

The queue waited for one-minute load below 20 before each launch. Other builds
and short GUI tests overlapped the first run. Disk pressure and CPU load varied
during all four runs. The worst sample delays were 139.9, 36.2, 2.2 and under
0.01 seconds respectively. The 5.5 Canvas input tail and 6.0 DOM pending-byte
peak warrant repeat measurements. Apply the
[20% rule](baud-to-the-bone-baseline.md) only to three paired idle runs. Retain
the separate 603-second 5.3 soak. A 6.0 SwiftShader launch stalled before the
first checkpoint. Keep #423 as the rollback for 6.0 and #418 for the DOM
change. Hardware WebGL, the full `Notcurses` sequence, native Windows and macOS
packages and Arm targets remain unqualified.

## Revised short controls, 28 December 2026

The same WSL2 host ran a 12-second request for each package with the original
box workload. Each run started all four workloads and recovered all four
shells. The first transition changed the divider, confirmed minimization and
changed the font from 10 to 11 pixels and the background to `#102438`. The
recorded interval can exceed the request when an interaction stalls. These runs
overlapped other host activity. A single sample cannot establish a performance
threshold.

| Package    | Mode        | Elapsed seconds | Captured responses / attempts | Sampled contexts |
| ---------- | ----------- | --------------: | ----------------------------: | ---------------: |
| 5.3 Canvas | GPU off     | 38.1            | 1 / 1                         | 0                |
| 5.5 Canvas | GPU off     | 29.4            | 0 / 1                         | 0                |
| 5.5 DOM    | GPU off     | 12.0            | 2 / 2                         | 0                |
| 6.0 DOM    | GPU off     | 12.0            | 2 / 2                         | 0                |
| 6.0 WebGL  | SwiftShader | 68.3            | 0 / 1                         | 2                |

The SwiftShader run observed WebGL on panes two and four initially and three
and four after the over-cap tab return. The dashboard area changed during its
timed observation, so the sample was excluded. The 5.5 Canvas sample missed the
slide. All 114 PNG files matched their hashes and contained more than two
colours. The short controls helped refine the crop boundaries and the deadline
check.

A separate 6.0 GPU-off smoke used the FFmpeg-enabled build in #446. To
reproduce it, use `target/notcurses-ffmpeg` in the workload wrapper and replace
`-d 6` and the final `b` with `-d 0.1` and `kmug`. It captured Mojibake in the
second pane and one of two dashboard responses in 12 seconds. All four shells
recovered. These samples cannot verify all four graphics demos or substitute
for the standalone #354 frame counts. Keep this variant separate from the
historical box comparison.

## Repeat with corrected crops, 28 December 2026

**Hold release.** On Ibara, the same WSL2 host, each Linux x64 package ran for
1,800 seconds with software rendering under Xvfb and IceWM. GPU acceleration
was disabled. The four workloads used the same scripts and the box variant
above. SHA-256 checks covered the executable, application archive and workload
scripts before and after the runs. The archive column shows the first 16
hexadecimal digits of the digest.

Each launch followed six ten-second readings with one-minute load below 20.8
and CPU usage below 60%. CPU affinity restricted the run to logical processors
0–23. Other builds continued on the host. The replay soak overlapped the end of
PR #423 and a second soak overlapped #434. The load columns give the number of
ten-second readings and the median and maximum one-minute load. Delay is the
largest difference in seconds between scheduled and actual sample start.

| Package | Archive          | Readings | Load      | Delay |
| ------- | ---------------- | -------- | --------- | ----- |
| #405    | 555c363dc9310e02 | 184      | 18.7/38.2 | 39.99 |
| #418    | cc58897814b504c2 | 183      | 32.2/56.9 | 46.35 |
| #423    | 55bf71f570375575 | 183      | 30.2/79.5 | 0.01  |
| #434    | 0f1cfc0978aff9cc | 183      | 19.8/44.5 | 0.01  |

Each run returned all four shells and verified the recorded hashes and colour
variation of 496 captures. All four panes retained the expected fallback at
every sample, Canvas on #405 and #418 and DOM on #423 and #434. No sample
showed a live WebGL context. A non-blank crop alone cannot confirm cell
fidelity or rule out stale content.

These recorded runs predate the per-pane workload-checkpoint and per-cell
raster checks described above. Their values remain as recorded; they were not
retroactively checked with the new gates and do not establish that those gates
pass. The release hold remains.

### Response and recovery

Triples below give p50/p95/p99 in milliseconds. The presentation column
includes only observed responses. The first gap is the zero-based sample index
of the first missing observation. The packaged-results table gives each run's
viewport-return count and timing. Each run supplied 180 two-frame measurements
and 180 interval frame-time p95s.

| Package | Samples | Observed | First gap | Presentation | Viewport return (ms) | Two frames   | Frame p95     |
| ------- | ------- | -------- | --------- | ------------ | -------------------- | ------------ | ------------- |
| #405    | 180     | 106      | 0         | 169/567/780  | 1465/3616/3911       | 79/1478/2166 | 250/1033/1317 |
| #418    | 180     | 99       | 0         | 184/449/3206 | 1990/7077/10981      | 68/1304/3052 | 367/1383/1767 |
| #423    | 180     | 174      | 88        | 160/367/439  | 119/347/361          | 42/134/250   | 33/83/183     |
| #434    | 180     | 175      | 8         | 149/291/356  | 110/312/552          | 41/89/223    | 33/67/117     |

### Memory and queues

Each triple covers 180 samples. RSS and heaps are in MiB. The last column gives
main-process PTY batch bytes awaiting flush, not total PTY backlog.

| Package | RSS            | Main heap | Renderer heap | Main-process batch bytes |
| ------- | -------------- | --------- | ------------- | ------------------------ |
| #405    | 1207/1262/1286 | 19/20/21  | 41/55/58      | 175/24909/37771          |
| #418    | 1241/1300/1319 | 19/20/21  | 40/55/57      | 555/21747/36983          |
| #423    | 993/1010/1017  | 19/20/31  | 33/42/49      | 545/28228/36195          |
| #434    | 968/993/1002   | 17/19/22  | 33/43/48      | 547/29084/36544          |

Pane numbers follow recap, box demo, Chafa and dashboard order. The count
covers non-empty parser intervals. Parser triples summarize callback-latency
interval p95s in milliseconds. Pending triples cover per-parser outstanding
byte high-water marks in bytes.

| Package | Pane | Intervals | Parser callback p95 (ms) | Parser peak pending bytes |
| ------- | ---- | --------- | ------------------------ | ------------------------- |
| #405    | 1    | 180       | 13/868/1357              | 1891/5568/7277            |
| #405    | 2    | 167       | 15/757/1403              | 162805/422626/559187      |
| #405    | 3    | 172       | 25/1186/2014             | 5014/13910/17754          |
| #405    | 4    | 180       | 13/1057/2405             | 21697/73279/92886         |
| #418    | 1    | 180       | 18/1288/2017             | 1866/7277/11465           |
| #418    | 2    | 167       | 19/1781/3181             | 137564/543286/552053      |
| #418    | 3    | 175       | 27/1759/2385             | 5014/18914/28758          |
| #418    | 4    | 180       | 17/1538/2368             | 17961/93270/101346        |
| #423    | 1    | 180       | 2/20/125                 | 157/936/1253              |
| #423    | 2    | 180       | 3/23/92                  | 40500/97731/128910        |
| #423    | 3    | 180       | 4/92/258                 | 5014/5014/5014            |
| #423    | 4    | 180       | 1/27/104                 | 3495/8038/12896           |
| #434    | 1    | 180       | 1/16/90                  | 157/817/1263              |
| #434    | 2    | 180       | 2/16/91                  | 39790/96218/152445        |
| #434    | 3    | 180       | 3/39/151                 | 5014/5014/5014            |
| #434    | 4    | 180       | 1/13/92                  | 3080/6148/9112            |

### Reproduce the first observation gaps

Run the pinned workloads from the start. Keep the preceding sample where
available and compare the two dashboard crops at the indicated step. The table
shows the last ten hexadecimal digits of the matching before and after hashes.
Both observations found the row at rest in every case.

| Package | Step | Seconds | Key | Two frames (ms) | Crop digest |
| ------- | ---- | ------- | --- | --------------- | ----------- |
| #405    | 0    | 0       | 1   | 254             | 4a6ce2087c  |
| #418    | 0    | 0       | 1   | 618             | 4a6ce2087c  |
| #423    | 88   | 880     | 2   | 250             | d7c850bd38  |
| #434    | 8    | 80      | 3   | 608             | 020d01aeca  |

A 300 ms animation can finish before the first capture. The baseline already
missed observations, so these gaps do not identify a first broken release. The
DOM runs observed more responses than either Canvas run. Comparing only
observed responses would exclude up to 81 attempts per build. The host load
also varied during the runs. These results cannot clear the #318 threshold.

Keep #322 and #317 open. Repeat on an idle machine with paired trials, check
hardware WebGL and complete the packaged target smokes. Confirm that each pane
presents the intended content, including after hidden-window recovery in #316.
If 6.0 regresses, compare against the 5.5 DOM renderer in #423. Use PR #418 to
isolate a regression introduced by removing Canvas.

## Repeat under lower starting load, 28 December 2026

**Hold the upgrade at the 5.3 baseline.** On Ibara (WSL2, Linux x64, Xvfb and
IceWM), each 30-minute software run began below a one-minute load of eight. The
harness used CPUs 16–31. Other builds and replays continued on the host. Load
shows the median and maximum sampled one-minute load. Delay is the largest
schedule slip in seconds. The archive column identifies the staged app.asar by
the first 16 digits of its SHA-256 digest. The driver verified package and
workload hashes before and after each run.

Each build produced 180 samples, 720 pane checks and 496 non-blank images with
verified digests. All four shells recovered in each run. Each sample used
Canvas on #405 and #418 or DOM on #423 and #434, with no WebGL contexts. A
complete sample needs all four panes. The workload columns count individual
checks without sufficient presentation evidence.

| Package | Archive          | Load       | Delay | Complete | Recap | Notcurses | Chafa | Dashboard |
| ------- | ---------------- | ---------- | ----- | -------- | ----- | --------- | ----- | --------- |
| #405    | a406dfd8760e5081 | 6.00/10.38 | 21.13 | 68       | 13    | 56        | 16    | 69        |
| #418    | cc58897814b504c2 | 6.56/14.24 | 23.16 | 66       | 22    | 66        | 26    | 70        |
| #423    | 55bf71f570375575 | 9.27/20.47 | 0.00  | 155      | 8     | 20        | 5     | 9         |
| #434    | 0f1cfc0978aff9cc | 8.57/17.46 | 0.00  | 149      | 6     | 17        | 3     | 17        |

### Response, recovery and memory under lower starting load

Triples show p50/p95/p99. Presentation includes only observed dashboard
responses. Two frames measures the delay to two animation frames after input.
Frame pacing summarizes interval p95s. All times are milliseconds.

| Package | Responses | Presentation | Two frames  | Return to viewport | Frame pacing |
| ------- | --------- | ------------ | ----------- | ------------------ | ------------ |
| #405    | 111       | 122/298/305  | 35/740/1233 | 831/1810/2517      | 267/783/1050 |
| #418    | 110       | 128/273/322  | 35/498/644  | 483/2105/2399      | 167/800/1050 |
| #423    | 171       | 130/282/297  | 30/69/88    | 91/143/183         | 17/33/33     |
| #434    | 163       | 125/266/305  | 31/57/85    | 89/190/229         | 17/33/33     |

| Package | RSS (MiB)      | Main heap (MiB) | Renderer heap (MiB) | Pending batch (bytes) |
| ------- | -------------- | --------------- | ------------------- | --------------------- |
| #405    | 1248/1313/1356 | 22/23/24        | 42/56/59            | 1326/23832/37034      |
| #418    | 1272/1322/1418 | 23/24/25        | 41/56/59            | 1301/24764/32384      |
| #423    | 1005/1085/1099 | 29/31/31        | 34/46/49            | 2154/30382/38539      |
| #434    | 1059/1090/1102 | 27/30/31        | 35/45/48            | 2090/29610/36321      |

Parser intervals exclude empty intervals. Pane order follows the workload
columns above. Pending bytes measure peak outstanding data per interval.

| Package | Pane | Intervals | Callback p95 (ms) | Pending bytes        |
| ------- | ---- | --------- | ----------------- | -------------------- |
| #405    | 1    | 180       | 9/789/1720        | 1682/5212/6335       |
| #405    | 2    | 174       | 9/1103/1645       | 162489/372587/555343 |
| #405    | 3    | 179       | 19/1284/1978      | 5014/12639/17754     |
| #405    | 4    | 180       | 8/1078/1977       | 14616/63134/73847    |
| #418    | 1    | 180       | 9/850/1307        | 1694/4640/6652       |
| #418    | 2    | 178       | 8/652/1557        | 146992/439239/528572 |
| #418    | 3    | 178       | 14/1154/1612      | 5014/13910/17754     |
| #418    | 4    | 180       | 8/771/1909        | 14340/68666/80887    |
| #423    | 1    | 180       | 1/4/13            | 157/684/948          |
| #423    | 2    | 180       | 2/7/14            | 40500/96242/108149   |
| #423    | 3    | 180       | 1/35/161          | 5014/5014/5014       |
| #423    | 4    | 180       | 1/4/9             | 3507/5972/6143       |
| #434    | 1    | 180       | 1/3/6             | 157/628/785          |
| #434    | 2    | 180       | 2/6/8             | 39790/93861/103826   |
| #434    | 3    | 180       | 1/17/55           | 5014/5014/5014       |
| #434    | 4    | 180       | 1/2/6             | 3405/5768/5825       |

### First missing observation in each lower-load run

Replay the box workload from the beginning through the indicated zero-based
step. The input image digests identify the dashboard captures taken either side
of the key. For other panes inspect the named workload at that step.

| Package | Step | Key | Pane      | Missing evidence                                        | Before                                                             | After                                                              |
| ------- | ---- | --- | --------- | ------------------------------------------------------- | ------------------------------------------------------------------ | ------------------------------------------------------------------ |
| #405    | 0    | 1   | dashboard | Dashboard progress glyphs lack complete raster evidence | `fd214f4186feff8482f608267e94dd5762bf965c753461f29944184a6ce2087c` | `fd214f4186feff8482f608267e94dd5762bf965c753461f29944184a6ce2087c` |
| #418    | 0    | 1   | dashboard | Dashboard progress glyphs lack complete raster evidence | `fd214f4186feff8482f608267e94dd5762bf965c753461f29944184a6ce2087c` | `fd214f4186feff8482f608267e94dd5762bf965c753461f29944184a6ce2087c` |
| #423    | 29   | 3   | Notcurses | Expected Notcurses marker is missing                    | `908ba19b72469d23719b62ab8967de5a6c0d9f45cc6f367bc00cbed7c850bd38` | `b8d5b75f0289624ce59bd16950131aa0941d072c31f72270651a485305e8314a` |
| #434    | 4    | 2   | dashboard | Dashboard progress glyphs lack complete raster evidence | `5b5888c235b00ef293327d8ee129da5f9271e64e63c9fdd7601e6355df51e68f` | `5b5888c235b00ef293327d8ee129da5f9271e64e63c9fdd7601e6355df51e68f` |

The baseline already misses dashboard progress at step zero. On #405, 25 of 69
missed responses took longer than the 300 ms animation to reach two frames. The
remaining 44 misses need a separate input-delivery check. Some Notcurses
samples capture the final report between demo runs. Neither observation
establishes a renderer regression. Comparing just the observed response
percentiles would discard failed observations.

Keep #317 and #322 open. Repeat with input receipt and capture armed before
dispatch. Retain the separate #318 soak, hardware WebGL, supported package
smokes and
[hidden-window checks](https://github.com/leynos/velocetty/issues/316). Compare
the 5.5 DOM build (PR #423) with 6.0 and the Canvas build (PR #418) with the
first DOM build.

All four runs exited with status 1. Of 720 pane checks per build, 154, 184, 42
and 43 respectively lacked complete evidence. The 6.0 DOM run verified 149 of
180 full samples against 155 on 5.5 DOM. Its observed presentation p95 was 266
ms against 282 ms, while viewport return p95 rose from 143 to 190 ms. These
single runs cannot establish a repeatable change against the #318 thresholds.
The 5.3 archive also differs from the preceding series, so do not pool those
measurements.

### Retained dashboard failure on 28 December 2026

A 45-second diagnostic on Ibara with the packaged 6.0 DOM build, Xvfb and
software rendering used the first-failure recorder introduced at `dfc5fa04`.
The key sequence was 1, 2, 3, 1, 2. At zero-based step 2 the two-frame check
took 37.88 ms. The runner observed no complete progress raster in ten attempts.
The second pane comparison also found no changing Chafa marker. All four shells
recovered. This is a missing observation. It cannot distinguish an input
failure from an animation that the probe missed.

The before and after PNG files were byte-identical within each pair. Each link
supplies both sides of that pair. The input crop is separate from the later
full-pane captures.

| Sample 2 evidence                                               | SHA-256 of each image                                              |
| --------------------------------------------------------------- | ------------------------------------------------------------------ |
| [Dashboard input](evidence/four-pane-step-2-input.png)          | `5b5888c235b00ef293327d8ee129da5f9271e64e63c9fdd7601e6355df51e68f` |
| [Dashboard, attempt 2](evidence/four-pane-step-2-dashboard.png) | `eecde20b5358c89def2a7b53e9524314f1c094b9ac30343cdef16df2a7383de7` |
| [Chafa, attempt 2](evidence/four-pane-step-2-chafa.png)         | `60ed8d2afb1b4d69b6e322f3e9c3676cdffc6fefd5a373074cd694319e19030c` |

After separating startup from timed samples, 45- and 90-second diagnostics
completed five and nine samples respectively with no incomplete checkpoints.
Both recovered all four shells. These short observations leave the 30-minute
comparison and paired idle trials open. Retain the existing release hold.
