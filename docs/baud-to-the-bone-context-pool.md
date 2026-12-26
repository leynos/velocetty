# Context pool replay

Issue #349 exercises the renderer's real Electron terminal panes and PTYs. The
replay is in `test/replay/context-pool.ts`. Its input fixture is the configured
shell command: each PTY prints three numbered `P<pid>-<number>` records and
then stays open. The PID distinguishes panes without a shared counter or an
extra test service. The probe reconstructs wrapped xterm lines before comparing
the records, so the split layout can narrow the terminal without changing the
expected stream.

Run the short case against a built revision's `dist/app/e2e-entry.mjs` and its
matching Electron executable:

```sh
timeout 240 xvfb-run -a bun test/replay/context-pool.ts \
  /path/to/expiring-scratch-evidence /path/to/revision/dist/app/e2e-entry.mjs \
  /path/to/electron webgl --cap=2 --preserve-pty
```

The last positional renderer is the **expected actual** renderer: `webgl`,
`canvas`, or `dom`. For the DOM fallback revision, add `--fallback=dom` to its
WebGL case. Run `canvas` on the earlier Canvas revisions and `dom` on the DOM
revision. Add `--disable-gpu` to a DOM run to start Chromium with GPU and WebGL
disabled. Add `--stress` for six focus cycles instead of one. Each run writes
screenshots at named checkpoints and `report.json` or `failure.json` to the
expiring scratch directory. The report records each pane's backend, visibility,
ordered PTY records, selection, failure count, cooldown and pending retry.

The pinned cap is two. `cap-minus-one`, `at-cap` and `over-cap` use one, two
and three simultaneously visible split panes. On WebGL, the third pane evicts
the least recently visible pane to the revision's fallback renderer. A supported
`WEBGL_lose_context` extension triggers a second fallback, followed by the
configured 500 ms cooldown and eventual WebGL reacquisition. A new tab covers
the split panes and releases their contexts; returning restores eligibility.
The replay then closes and reopens a split pane and checks that the old UID is
gone. It selects a record in every pane before and after these transitions.
Finally, a deliberately missing record checks that the same assertion fails for
the negative control.

| Checkpoint         | Pane count | WebGL expectation | Additional state                                    |
| ------------------ | ---------: | ----------------: | --------------------------------------------------- |
| `cap-minus-one`    | 1          | 1                 | First PTY has ordered records 1–3.                  |
| `at-cap`           | 2          | 2                 | Both split panes retain their own records.          |
| `over-cap`         | 3          | 2                 | First pane moves to Canvas or DOM.                  |
| `context-lost`     | 3          | At most 2         | Lost owner falls back with one failure and a retry. |
| `reacquired`       | 3          | 2                 | Lost owner regains WebGL after cooldown.            |
| `tab-hidden`       | 4          | At most 2         | Three split panes become ineligible.                |
| `tab-restored`     | 4          | At most 2         | Three split panes become visible again.             |
| `pane-closed`      | 2          | At most 2         | Closed UID and its slot are absent.                 |
| `pane-reopened`    | 3          | At most 2         | New UID and PTY records appear.                     |
| `cycle-*`, `final` | 3          | At most 2         | Focus cycles retain records and selection.          |

On Canvas and DOM runs, the expected WebGL count is zero at every checkpoint.
Every backend must retain three ordered records per pane and support selection.

This probe reads React fibre and xterm addon internals only inside the replay.
The production pool keeps its existing public API. A missing or changed private
field fails the replay explicitly, so a future xterm upgrade requires reviewing
the adapter against that version before accepting its evidence.
