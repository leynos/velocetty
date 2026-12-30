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
actual renderer must match the expected fallback. WebGL defaults to
SwiftShader. Add `--stress` to repeat the focus cycle six times.

The launcher verifies the actual build and renderer before the trial. It
preserves real PTY records while installing the observer. The mounted cap must
match the configured value of two. Both `--cap=2` and `--preserve-pty` are
optional. Each run saves screenshots and `report.json` or `failure.json` with
build identity, shell input, expected records and observed pane states. Keep
failed captures and repeat on the matching earlier revision before attributing
any discrepancy to the migration.

A successful report records three `negativeControls` results. The verifier must
reject a missing PTY record, lost selection and a pending retry after closure.
The recorder refuses to write a success report without these results.

Once the output directory exists, startup failures write `failure.json` with
`stage: "startup"`, the failing `step`, requested revision and renderer, the
original error and any completed identity checks. A profile, launch or first
window failure records `observed: null` and
`observationError: "No Electron page available"`. No screenshot is possible at
that point.

From renderer readiness onwards, the launcher attempts to read the panes and
save `failure.png` before teardown. An unavailable pane read records
`observed: null` and `observationError`. A successful read of zero panes records
`observed: []`. The writer still saves JSON if the screenshot fails. If
writing the report or releasing resources also fails, the launcher warns about
the secondary errors and propagates the original failure.

### Opt in to a hardware run

Run from the physical display session with the matching executable. For
example, on a 6.0 build run the following command.

```sh
timeout 240 bun test/replay/context-pool.ts "$OUT/hardware" packaged "$APP" webgl 6.0 --hardware-gpu
```

`--hardware-gpu` removes the forced SwiftShader switch. It requires an actual
WebGL renderer and cannot be combined with `--disable-gpu`. The `driver` record
includes the ANGLE switch, Electron feature status and the unmasked vendor and
device from the terminal's existing live WebGL2 context. Some Chromium versions
report a combined WebGL status and omit the separate WebGL2 field. The report
records the missing field as `null`. The combined status must be enabled. If
supplied, the separate status must also be enabled.

The hardware check rejects software, masked or unrecognized drivers. The
recognized devices cover selected NVIDIA, AMD, Intel and Apple families. A pass
establishes the observed renderer identity. Physical GPU qualification still
requires evidence from a known machine and display session. Xvfb and
SwiftShader runs cannot supply that evidence.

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
requires the complete set of surviving panes, including those in fallback. Only
a recorded closure removes an expected owner. Each check compares the original
selection and three ordered records against each pane's UID, including its
final numbered sentinel. Removing a record and clearing a selection in copies
of the final state must each fail the corresponding check.

| Checkpoint         | Pane count | WebGL expectation | Additional state                                               |
| ------------------ | ---------: | ----------------: | -------------------------------------------------------------- |
| `cap-minus-one`    | 1          | 1                 | First PTY has ordered records 1–3.                             |
| `at-cap`           | 2          | 2                 | Both split panes retain their own records.                     |
| `context-lost`     | 2          | 1                 | Lost owner falls back with one failure and a retry.            |
| `reacquired`       | 2          | 2                 | Lost owner regains WebGL after cooldown.                       |
| `over-cap`         | 3          | 2                 | First pane moves to Canvas or DOM.                             |
| `tab-hidden`       | 4          | 1                 | Three split panes become ineligible.                           |
| `tab-restored`     | 4          | 2                 | Three split panes become visible again.                        |
| `tab-closed`       | 3          | 2                 | Original split UIDs retain their selections after tab closure. |
| `pane-closed`      | 2          | 2                 | Closed UID and its slot are absent.                            |
| `pane-reopened`    | 3          | 2                 | New UID and PTY records appear.                                |
| `cycle-*`, `final` | 3          | 2                 | Focus cycles retain records and selection.                     |

On Canvas and DOM runs, the expected WebGL count is zero at every checkpoint.
Every backend must retain three ordered records per pane and support selection.

### Distinguish recency from insertion order

Before `final`, the WebGL replay waits up to five seconds for three eligible
participants. It captures the shared pool through an attached owner, then
checks whether the waiting pane exposes a pending retry policy. When the retry
state and method are available and the pool is full, it calls the public
visibility synchronization method once before applying explicit recency
pressure. `recency.passive` records whether that observation was supported and
attempted, why it was skipped when applicable, and whether it attached a
renderer or claimed a slot. An observed retry that acquires at full capacity
fails the replay. Builds without the retry coordinator, and builds with no
pending retry, record those outcomes without assuming that they wait passively.

The eviction check then makes a separate explicit request. In that renderer
turn, the probe releases and reinserts owner B, refreshes owner A through the
mounted visibility method, then requests a slot for C. A was inserted earlier
and refreshed later. First-in, first-out eviction would discard A. The
`recency` evidence must instead show A and C in both the pool and the attached
renderers. The probe selects the three participants and applies pressure in one
renderer turn so a scheduled retry cannot invalidate the observation. Unit
tests cover the passive retry, the optional retry/request intent, and a request
routed through the passive path as a negative control. Another unit test runs
the recency challenge with a deliberately incorrect eviction policy.

### Check closed resources

For both tab and split closure the command layer first captures the shared pool
through `synchronizeOwnerAndReadPoolHandle`. That command refuses a hidden
owner, then restores its capture seam before returning. The command passes the
captured pool handle to `closePaneAndInspectResources`; this function retains
the closing component and WebGL context, closes the pane, and reads the
released resources without synchronizing renderer visibility. Synchronizing a
visible owner during cooldown can detach its renderer and fail the capture, so
the side effect stays at the command call site. Pool and retained-component
handles are disposed in `finally` blocks.

The `trigger` command in `pool-passive-retry.ts` temporarily observes
`retryWebGLRenderer` and requires a call during visibility synchronization
before returning an outcome marked as renderer-mutating. Its separate `read`
query inspects attachment and pool membership without synchronizing or invoking
renderer methods. Both the retry observer and pool capture restore the original
method even if synchronization fails. `pool-acquisition.ts` restores its
`ensureWebGLRenderer` wrapper through `stop`, called in `withAcquisition`'s
`finally`; `pool-retry.ts` similarly restores its unmount wrapper through
`watcher.stop` in the close path's `finally`. The lifecycle and retry-intent
unit tests cover those restoration paths. After unmount the probe examines
these references independently of the surviving DOM nodes. The `cleanup`
samples must show no pool entry, attached renderer, parented WebGL canvas or
pending retry. A WebGL run must check at least one live owner. When no WebGL
pool is observable on a fallback run, membership is `null`. An additional
negative control injects a pending retry into a copy of a cleanup record and
requires rejection.

After `final`, the probe focuses a visible WebGL owner and triggers context
loss. The formerly active split may have lost its slot during the recency
check. Once the fallback has a pending retry, the probe closes that split
through the keyboard. It retains the timer identifier and checks the same timer
is pending at entry to `componentWillUnmount`. The probe marks the start and
end of this synchronous call. It checks the Chromium trace for a matching
`TimerRemove` event on the same renderer thread between the marks. It leaves
the application's timer functions unchanged. Both `pendingAtUnmount` and
`cancelledAtUnmount` in `cleanup[].cancellation` must be true. A retry that
expired before unmount cannot satisfy the check.

After the close, the probe waits for both surviving panes to fit their new
dimensions, including in the coalesced trial. The `pending-retry-closed`
checkpoint records their UIDs, ordered PTY records, selections and renderer
ownership. It checks each survivor against its original records and selection
without selecting again. Inspect `pending-retry-closed.png` alongside the
checkpoint in `report.json` or `failure.json` for the settled layout.

The browser controls context reclamation. A disconnected canvas can still have
a live context while the observer holds a reference. `contextLost` reports the
browser's answer before releasing that handle. The separate pending-retry case
does not count as evidence of reclaiming a live owner's context.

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

Simulate loss on the active second split before opening the third. At cap plus
one, a waiting pane can claim the vacant slot during cooldown. A passive retry
then waits for capacity and cannot evict the new owner. Earlier three-pane
recovery checks timed out on both 5.5 and 6.0. Later migration-only passes are
recorded below; the earlier failures remain unclassified. The subsequent third
split still tests eviction of the oldest owner.

The mounted terminal records `lastFailureAt` using the renderer's wall clock in
epoch milliseconds. Before triggering loss, the probe installs a temporary
observer on the target's `ensureWebGLRenderer`. It timestamps entry to the
synchronous acquisition call and retains the first transition from no add-on to
an attached add-on. A failed initialization detaches before returning. The
recovered pane's `acquisition` records its UID, `failedAt` and `acquiredAt`.
The failure time must match the loss checkpoint, and acquisition must start at
least 500 ms later. `observedAt` bounds the later recovery sample. A slow
screenshot cannot excuse an early acquisition.

The probe checks eviction, cooldown state, reacquisition, cleanup and occupancy
at named checkpoints. It cannot establish that ownership remains stable during
the intervals between them. SwiftShader results leave physical GPU behaviour
open.

### Later migration-only observations

Later short and stress trials passed on the packaged migration builds below.
Under Xvfb, the four SwiftShader WebGL runs captured 13 short or 18 stress
checkpoints. The two 6.0 DOM runs with GPU acceleration disabled captured 10
short or 15 stress checkpoints. All six caught the negative control. The passes
apply only to the listed artefacts and combinations. They leave the earlier
selection failures below unexplained.

| Migration build     | Renderer and fallback   | app.asar SHA-256                                                   | Passive retry                                          |
| ------------------- | ----------------------- | ------------------------------------------------------------------ | ------------------------------------------------------ |
| xterm.js 5.5 (#320) | WebGL with DOM fallback | `f400840f4b670b46ec9a0d1d05157ad89202dd49c23e50643ec757fa67e14748` | Supported and observed; no slot acquired               |
| xterm.js 6.0 (#321) | WebGL with DOM fallback | `942cfc9cbbb5179064832e6789d1fdc5654ad4d15d0e0c8817a13d24559f65ce` | Retry coordinator unavailable; no attempt was inferred |
| xterm.js 6.0 (#321) | DOM with GPU disabled   | `942cfc9cbbb5179064832e6789d1fdc5654ad4d15d0e0c8817a13d24559f65ce` | No WebGL retry applies                                 |

The #447 qualification records retain all six reports. Physical GPU behaviour
remains open. Earlier timeout and disconnect reports remain part of the record
and have not been assigned a cause.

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

The earlier migration trial failed the ordinary tab transition. Opening the
second tab shifted the Linux terminal area. All three established split panes
shrank from 15 rows to 13. In the 6.0 DOM run their selections were present in
the `tab-hidden` mount sample and empty in the settled sample, with all
numbered records intact. The matching 5.5 DOM run retained all three
selections. This is a failed selection check for #349 and #456. It prevents
qualification of later checkpoints in the affected run.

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

The following captures from matrix 13 show the 6.0 migration alone, before the
timer observation changes. Compare each UID's expected records and selection
with its observed state when the new tab covers the splits.

| Trial        | Report                                           | Before covering the splits                                       | Covered splits                                                   |
| ------------ | ------------------------------------------------ | ---------------------------------------------------------------- | ---------------------------------------------------------------- |
| DOM short    | [JSON](evidence/issue-349/6.0-dom-short.json)    | [over-cap](evidence/issue-349/6.0-dom-short-over-cap.png)        | [tab-hidden](evidence/issue-349/6.0-dom-short-tab-hidden.png)    |
| DOM stress   | [JSON](evidence/issue-349/6.0-dom-stress.json)   | [over-cap](evidence/issue-349/6.0-dom-stress-over-cap.png)       | [tab-hidden](evidence/issue-349/6.0-dom-stress-tab-hidden.png)   |
| WebGL short  | [JSON](evidence/issue-349/6.0-webgl-short.json)  | [reacquired](evidence/issue-349/6.0-webgl-short-reacquired.png)  | [tab-hidden](evidence/issue-349/6.0-webgl-short-tab-hidden.png)  |
| WebGL stress | [JSON](evidence/issue-349/6.0-webgl-stress.json) | [reacquired](evidence/issue-349/6.0-webgl-stress-reacquired.png) | [tab-hidden](evidence/issue-349/6.0-webgl-stress-tab-hidden.png) |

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

### Recency, disposal and hardware refusal

A later local #463 and #434 integration used the packaged `app.asar` digest
`15316c29af86e78abbef44d1ae04cc1d251caddeae9a5d8e05be0af7c4bafb52`. The short
and stress WebGL runs identified SwiftShader. Both refreshed owners survived
the controlled retry. The four closures across those runs released their slots
and add-ons, detached their WebGL canvases and left no retry pending. None had
a pending timer before closure. At that revision, only a test double covered
pending retries. All four contexts still returned `contextLost: false` while
retained for inspection.

With `--hardware-gpu` on the same Xvfb host, startup selected DOM. The renderer
guard rejected the run and saved the build identity, the observed pane and a
screenshot. This confirms refusal of a fallback on this host. Physical GPU
qualification remains open.
