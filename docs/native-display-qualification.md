# Qualify packaged displays

**Hold for #322.** The #458 checks supply evidence to the xterm.js 6 migration
(#317) and the four-pane workload (#355 in #340). Neither a headless run nor a
working legacy Canvas window establishes native presentation on xterm.js 6.
Keep the [baseline](hidpi-baseline.md), [terminal](terminal-scale.md) and
[chrome](hidpi-chrome.md) captures separate until they use the same package.

## Run the checklist

Use an expiring scratch directory for `OUT`. Install the repository's Bun
dependencies and Playwright Chromium for offline PNG decoding. Start with
`plan` and run `audit` after each new capture. Omitted rows remain untested.

```sh
audit=test/replay/hidpi/qualification/run.ts
bun "$audit" plan > "$OUT/manifest.json"
bun "$audit" audit "$OUT/manifest.json" > "$OUT/results.json"
```

For each of Linux Wayland, Linux X11, WSLg Wayland, Windows and macOS, run both
DOM and WebGL at 100%, 125%, 150%, 175%, 200% and 250%. Record a compositor's
unavailable factor as `unsupported` with a non-empty `reason` instead of
substituting the closest scale. Leave absent machines `untested`. The Linux
probes cannot drive the Windows or macOS native capture APIs. Collect
equivalent reports on those systems before claiming coverage.

1. Record the machine, OS, compositor, display, GPU, driver, fonts, package
   hash, renderer bundle SHA-256 and packaged xterm.js version. Verify these
   against the build and retain the manifest with both probes. The harness's
   `workspaceXterm` can differ from the package. The audit treats bundle,
   hardware, version and GPU identity as operator attestations.
2. On Linux choose `wayland` or `x11` explicitly and use fresh directories.
   Request the actual desktop scale. Leave force-scale and SwiftShader flags
   unset. At 200% set `HIDPI_REFERENCE_1X` separately for each command to its
   matching 100% capture directory. Use identical package, renderer, fixture,
   zoom and fonts. Keep virtual displays and forced controls separate.

   ```sh
   export HIDPI_EXECUTABLE="$PWD/dist/linux-unpacked/hyper"
   HIDPI_SCALE_CYCLE=1 HIDPI_HOST_CAPTURE=1 \
     bun test/replay/hidpi/run.ts "$OUT/grid" wayland dom
   bun test/replay/hidpi/chrome.ts "$OUT/chrome" wayland
   bun "$audit" chrome "$OUT/chrome" 200
   ```

3. During the terminal probe, wait for `ready.json`. Capture only that
   disposable, unobscured window by title and process identity at physical size
   from the host. Atomically place `host.png` there within 90 seconds. Abort on
   occlusion or uncertain identity. Never capture the desktop or a user
   session. Record app and host offsets from the window borders before
   comparison. Preserve the full frames, crops, grid bytes, cell snapshot,
   reports and zoom telemetry together. The following coordinates apply only to
   the measured legacy WSLg pair.

   ```sh
   crop='{"appX":64,"appY":60,"hostX":48,"hostY":0,"width":1472,"height":600}'
   bun "$audit" host "$OUT/grid" "$crop"
   ```

4. Move between two differently scaled monitors and back, change display
   scale live, resize and switch font and theme. Repeat with split panes,
   keyboard focus, selection, pointer hit testing and a scrolled buffer. Record
   each negotiated scale, position, cell, cursor and context count before and
   after. Require recovery without stale text, blurred images, input drift or
   context leaks. Retain host crops of the title, divider, focus outline and
   menu as well as text. Review at 1:1. Use Manday at 2× as a visual reference
   only. The scripted zoom cycle cannot test a move.
5. Run #355 against the same package with hardware acceleration and again
   with the GPU disabled. Keep the separate #318 hidden-window soak for #316.
   Check the schedule, per-pane presentation and sampled telemetry alongside
   the machine-readable checks.

   ```sh
   bun "$audit" workload "$OUT/four-pane"
   ```

Replace the corresponding plan entry with a recorded row. The example uses a
placeholder digest. Paths resolve from the invoking directory. Omit `hostCrop`
or `chrome` if absent and expect an incomplete result.

```json
{
  "rows": [{
    "platform": "wslg", "percent": 200, "renderer": "dom",
    "status": "recorded", "display": "native", "gpu": "software",
    "hardware": "Ibara WSL2 SwiftShader", "version": "6.0.0",
    "bundle": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    "terminal": "./grid", "chrome": "./chrome",
    "hostCrop": {"appX":64,"appY":60,"hostX":48,"hostY":0,"width":1472,"height":600}
  }]
}
```

Set `display` to `native`, `forced` or `virtual` and `gpu` to `hardware`,
`software` or `unknown`. Add a top-level `fourPane` with `folder` containing
`events.json` and `samples.jsonl`, and `bundle` matching the trial. Add
`fourPane.performance` only after three paired idle runs. Set `idle` to `true`
and supply `pairs` of `baseline` and `candidate` objects, each with positive
p95 values for `parserMs`, `frameMs`, `restoreMs` and `workingSetMiB`. Retain
raw measurements. A median above 120% of the baseline median holds the
comparison.

## Interpret results

The audit rejects duplicate targets and malformed manifests with exit 2. Exit 1
reports holds, including missing trials, failed checks and missing performance
evidence. Exit 0 clears automated checks only. Review manual observations and
package identity before a release decision. An `observed` row covers only its
static display and scripted zoom checks. An `unsupported` row records a
platform limit and still holds the automated decision. An operator must review
the reason before changing the set of required cases.

- Compare physical dimensions to negotiated scale, allowing one pixel of
  rounding at fractional scales. Check each renderer's grid bytes, cell digest
  and backing separately. Require every zoom-step cell digest to match the
  verified trial fixture after ignoring spare fitted rows and columns. Compare
  three static frames per trial. Require zero changed pixels across repeats, as
  observed in the [5.3 trials](evidence/hidpi-5.3/manifest.json) and the four
  recorded DOM and WebGL trials below. Hold a noisy trial for separate backend
  calibration before allowing any non-zero tolerance. Reject a doubled 1×
  control at 2× and a stale zoom frame beyond that tolerance. Preserve
  `enlarged.png` and `scale-stale.png` alongside the native frames. The audit
  decodes each image and checks the reported differences against their pixels.
  The stale crop simulates a scaling error by resampling an earlier capture. It
  cannot establish whether an actual retained atlas would pass or fail.
- Decode the independent [title reference](hidpi-chrome.md) for the reported
  scale, Electron version, zoom and fixture. Require the archived title to
  match it pixel for pixel before checking damage controls. The reported title
  repeat tolerance cannot exceed 0.1% of the crop. Only the first title crop is
  archived, so the audit cannot remeasure the other two title frames.
- Require exact RGB equality over a preselected host crop covering at least
  half the app frame with at least one horizontal colour change per column on
  average. No alignment search, resampling or colour correction occurs.
  Investigate colour-managed differences before changing tolerances.
- Verify the four sentinels, checkpoint recovery, sample counts, monotonic
  timeline, minimize and divider transitions every sixth sample and at most two
  live contexts. Gaps above 30 seconds or no sampled contexts hold the audit.
  Samples cannot exclude brief over-cap peaks.

## Ibara WSL2 evidence

The xterm.js 6.0.0 terminal build used Electron 45.2.1, Chromium 156.0.8078.75
and SwiftShader. Its renderer bundle digest was
`914156974e7523a59e33aba6003097a197aaece795dc1c8325581b4e026b60ad`. Four trials
were incomplete and 56 untested.

| Evidence                                          | DOM        | WebGL      |
| ------------------------------------------------- | ---------- | ---------- |
| WSLg negotiated 200%, zoom 1.2                    | 1600 × 800 | 1600 × 800 |
| Stale zoom control, changed pixels                | 40,284     | 47,771     |
| Xvfb forced 200%, doubled control, changed pixels | 42,932     | 68,344     |
| WSLg xterm.js 6 host pair                         | Occluded   | Occluded   |

Both renderers preserved the sentinel selection across four zoom transitions.
Neither qualified the image layer. Both host attempts stopped without a
screenshot. The two separate 5.3 Canvas Wayland comparisons matched all 883,200
pixels with 13,324 horizontal edges each. The #457 chrome package rejected blur
at all six forced X11 scales. At WSLg 200% it rejected 8,707 blurred and 2,544
doubled pixels using command dispatch without verifying shortcuts. These builds
cannot supply the missing xterm.js 6 host pairs.

The four archived 30-minute GPU-disabled #355 controls recorded zero sampled
WebGL contexts. Input to two animation frames is a proxy for presentation.

| Package    | Samples | Transitions | Largest interval (s) | Input proxy p95 (ms) |
| ---------- | ------: | ----------: | -------------------: | -------------------: |
| 5.3        | 169     | 29          | 116.2                | 1124.7               |
| 5.5 Canvas | 181     | 31          | 46.2                 | 1752.8               |
| 5.5 DOM    | 181     | 31          | 12.2                 | 69.7                 |
| 6 DOM      | 181     | 31          | 10.0                 | 69.4                 |

Native Linux, Windows, macOS, mixed-display moves, remaining WSLg factors,
hardware context churn and paired idle thresholds remain outstanding.
