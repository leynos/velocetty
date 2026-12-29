# Context pool replay

Issue #349 exercises the renderer's real Electron terminal panes and PTYs. The
replay is in `test/replay/context-pool.ts`. Its input fixture is the configured
shell command: each PTY prints three numbered `P<pid>-<number>` records and
then stays open. The PID distinguishes panes without a shared counter or an
extra test service. The probe reconstructs wrapped xterm lines before comparing
the records, so the split layout can narrow the terminal without changing the
expected stream.

The renderer cannot read the shell PID independently. The fixture therefore
uses Bash's `$$` in its first record as the ownership contract. At creation,
the probe accepts only `P<digits>-1` and rejects any PID already seen in the
run. It pins the PID to the mounted UID, derives all three expected records and
the ASCII selection length from that identity, and never resets the expectation
after a resize or tab change. This verifies continuity from the first
observation. It cannot detect a consistently misidentified stream before that
observation.

## Running the probe

Use Linux with Bun dependencies, Bash, Xvfb and the matching packaged
executable or development entry and Electron binary. Use a fresh output
directory under an expiring scratch task for each run. For example, set `OUT`
to that task and `APP` to the unpacked 5.3 executable.

```sh
timeout 240 xvfb-run -a -s '-screen 0 1600x1200x24' \
  bun test/replay/context-pool.ts "$OUT/53" packaged "$APP" webgl 5.3
timeout 240 xvfb-run -a -s '-screen 0 1600x1200x24' \
  bun test/replay/context-pool.ts "$OUT/dev" "$ENTRY" "$ELECTRON" dom 6.0 --disable-gpu --stress
```

The renderer and xterm.js generation arguments describe the expected running
build. Use `webgl`, `canvas` or `dom` and `5.3`, `5.5` or `6.0`. For WebGL, 5.3
and 5.5 default to Canvas fallback. Specify `--fallback=dom` for the 5.5 build
after #320. Version 6.0 defaults to DOM fallback. Select `canvas` or `dom`
directly to switch off WebGL in the profile. With `--disable-gpu`, the profile
requests WebGL but Chromium disables graphics acceleration and WebGL, so the
actual renderer must match the expected fallback. Other runs use SwiftShader.
Add `--stress` to repeat the focus cycle six times.

The launcher verifies the actual build and renderer before the trial. It
preserves real PTY records while installing the observer. The mounted cap must
match the configured value of two. Both `--cap=2` and `--preserve-pty` are
optional. Each run saves screenshots and `report.json` or `failure.json` with
build identity, shell input, expected records and observed pane states. Keep
failed captures and repeat on the matching earlier revision before attributing
any discrepancy to the migration.

## Checkpoints

The pinned cap is two. `cap-minus-one`, `at-cap` and `over-cap` use one, two
and three simultaneously visible split panes. On WebGL, the third pane evicts
the least recently visible pane to the revision's fallback renderer. A supported
`WEBGL_lose_context` extension triggers a second fallback, followed by the
configured 500 ms cooldown and eventual WebGL reacquisition. A new tab covers
the split panes and releases their contexts. Returning restores eligibility.
The replay then closes and reopens a split pane and checks that the old UID is
gone. Each new pane selects its complete first record once, including any
continuation rows when the PID and suffix wrap. The focus cycle uses xterm's
text area because a mouse click would start a new selection. Every checkpoint
checks the original selection and three ordered records against each pane's
UID, including its final numbered sentinel. Removing a record and clearing a
selection in copies of the final state must each fail the corresponding check.

| Checkpoint         | Pane count | WebGL expectation | Additional state                                               |
| ------------------ | ---------: | ----------------: | -------------------------------------------------------------- |
| `cap-minus-one`    | 1          | 1                 | First PTY has ordered records 1–3.                             |
| `at-cap`           | 2          | 2                 | Both split panes retain their own records.                     |
| `over-cap`         | 3          | 2                 | First pane moves to Canvas or DOM.                             |
| `context-lost`     | 3          | At most 2         | Lost owner falls back with one failure and a retry.            |
| `reacquired`       | 3          | 2                 | Lost owner regains WebGL after cooldown.                       |
| `tab-hidden`       | 4          | 1                 | Three split panes become ineligible.                           |
| `tab-restored`     | 4          | 2                 | Three split panes become visible again.                        |
| `tab-closed`       | 3          | 2                 | Original split UIDs retain their selections after tab closure. |
| `pane-closed`      | 2          | 2                 | Closed UID and its slot are absent.                            |
| `pane-reopened`    | 3          | 2                 | New UID and PTY records appear.                                |
| `cycle-*`, `final` | 3          | 2                 | Focus cycles retain records and selection.                     |

On Canvas and DOM runs, the expected WebGL count is zero at every checkpoint.
Every backend must retain three ordered records per pane and support selection.

## Interpretation

A packaged 5.3 WebGL trial reached all 11 short-case checkpoints. The initial
three checkpoints showed one, two and two live slots, with Canvas on the first
pane after eviction. The same pane still had a pending retry after eviction.
The pool can change owners between observations. On tab restoration in 5.3, one
sample showed one occupied slot and two pending retries. A second sample 325 ms
later showed two occupied slots. The probe allows five seconds for eligible
panes to fill the available slots. It rejects excess slots and records the
first sample at capacity. During simulated context loss it takes the fallback
sample immediately to capture the cooldown.

The mounted terminal records `lastFailureAt` using the renderer's wall clock in
epoch milliseconds. The probe obtains `observedAt` by evaluating the same clock
adapter in the renderer immediately before reading the panes. This conservative
timestamp excludes time spent transferring a captured sample back to the test
process. The injected clock is independent of the frame recorder's performance
timer.

The probe checks the initial eviction, cooldown state, observed reacquisition
and occupancy at named checkpoints. It cannot establish that ownership remains
stable during the intervals between them. SwiftShader results leave physical
GPU behaviour open.

The replay reads React fibre and xterm add-on internals inside the mounted
application. Recheck those fields when upgrading xterm. The production pool
keeps its existing public API.

## Selection and vertical resizing in #349 and #456

A newly mounted pane can receive its records before the first fit. The probe
captures `mounted` before waiting for layout so it can check initial eviction.
It then waits through the layout debounce and checks the new pane's row count
against the fit add-on's proposed rows. Only then does it select the first
record. The `panes` sample checks settled state. The probe never reselects an
established pane. It also allows layout to settle across tab and pane changes.

In a packaged Linux DOM run with GPU acceleration disabled, the third pane
initially had 14 rows. Its fit changed that to 15. On xterm.js 6.0 an early
selection disappeared in the same millisecond as that resize. On 5.5 the
selection survived. Waiting for the first fit prevents this setup race.

The migration alone failed the ordinary tab transition. Opening the second tab
shifted the Linux terminal area. All three established split panes shrank from
15 rows to 13. In the 6.0 DOM run their selections were present in the
`tab-hidden` mount sample and empty in the settled sample, with all numbered
records intact. The matching 5.5 DOM run retained all three selections. This is
a failed selection check for #349 and #456. It prevents qualification of later
checkpoints in the affected run.

The 6.0 `SelectionService` explicitly clears the selection on a row-count
change. Its resize listener references
[xterm.js issue 5300](https://github.com/xtermjs/xterm.js/issues/5300). Compare
the row counts and selections by UID in `failure.json` with the preceding
screenshot and `tab-hidden.png`. A test that switches back before the debounce
expires can miss this failure.

The repeat matrix ran short and stress cases on four packaged Linux builds. All
twelve 5.3 and 5.5 cases passed, including Canvas and DOM fallback builds and
their corresponding WebGL runs. Both 6.0 DOM cases and both 6.0 WebGL cases
lost all three selections when the second tab opened. The stress cases stopped
at that checkpoint before the focus loop.

In a separate diagnostic run, compensating for the 34-pixel change in tab
height kept all three panes at 15 rows. The 6.0 DOM and WebGL runs then passed
nine and eleven checkpoints respectively. Both negative controls fired. The
ordinary transition remains the acceptance test.

## Distinguishing a tab close from a split close

The first #456 integration candidate restored the selections when the terminal
height changed at constant width. A separate failure followed at `pane-closed`.
In a captured 6.0 DOM run, all three surviving split panes still measured seven
columns and 13 rows after the debounce. Their fit add-ons proposed seven
columns and 15 rows. Closing a split at that point combined the pending height
change with a width change to 12 columns.

The nine selected cells initially occupied two physical rows. Reflow merged
them onto one row, and the simultaneous height change cleared the selection.
The PTY records remained intact. A WebGL run also lost selections when the
panes grew to 13 columns and 15 rows. The unchanged-width guard cannot infer a
new range safely from text alone.

The standard replay checks each surviving UID against its own proposed columns
and rows, allowing five seconds after the layout debounce. It records
`tab-closed` before closing a split. The checkpoint includes the immediate
`mounted` and subsequent `panes` samples with measured and proposed geometry.
In separate diagnostic runs, allowing the height-only resize to finish before
closing the split preserved selections on DOM and WebGL.

To exercise overlapping changes, add `--coalesced-close` to the same command
with a fresh evidence directory. This diagnostic omits the wait for the
tab-close fit. It retains both checkpoints and all selection checks. Inspect
`coalescedClose` and compare `tab-closed` with `pane-closed` in the report or
failure record. Timing can still allow the fit to finish first. A run with
separate resizes cannot establish that the combined resize is safe. The first
candidate failed this diagnostic for #349 and #456.

## Local integration of #463 and #434

The wider selection fix in the combined xterm.js 6.0 build passed eight
packaged Linux runs on Xvfb. The `app.asar` SHA-256 digest was
`28e58fbeded0596ccc9427a0b42d4298280637e4e3abfc63cf5446ac1d6e4ffb`.

| Renderer          | Short checkpoints | Stress checkpoints | Settled close | Coalesced close |
| ----------------- | ----------------: | -----------------: | ------------- | --------------- |
| GPU-disabled DOM  | 10                | 15                 | Both passed   | Both passed     |
| SwiftShader WebGL | 12                | 17                 | Both passed   | Both passed     |

In every settled run the first surviving pane measured seven columns by 15 rows
at `tab-closed`. All four coalesced runs captured seven columns by 13 rows at
that checkpoint. At `pane-closed`, the pane had 15 rows and measured 12 columns
on DOM or 13 on WebGL. Both negative controls fired in every run. These results
cover the local combination only. The migration alone still has the recorded
failure, and physical GPU qualification remains open.
