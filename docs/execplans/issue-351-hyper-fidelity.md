# Restore measured Hyper visual fidelity

Status: APPROVED

The user approved this plan for #351 on 26 December 2026. Local checks passed.
Windows glyph verification passed. Manual macOS review moved to #469.

## Purpose and context

A terminal user should see the same chrome, tab geometry, text placement and
interaction feedback as the fork baseline when using equivalent features. Keep
deliberate product changes. Read the roadmap, developer guide, product
requirements, Velocetty design, Hyper codebase guide, ADRs 0002, 0003, 0004,
0005 and 0010, and plans 1.4.16 to 1.4.19 and 9.2.4 before classifying drift.

## Constraints

Use separate git-donkey worktrees, local build output and expiring scratch
evidence. Preserve accessibility, keyboard operation and the supported styling
contract in #250. Respect the CSS Modules inventory in #55 and the migrations
recorded in #59 and #65. Do not restore retired selectors, add a compatibility
layer or change renderer dependencies. Inspect PR #68's remote commit
separately from the owner's three unpublished commits. Reuse coverage where
possible.

## Tolerances (exception triggers)

The seven surface modules and their React owners give a review boundary of
fourteen production files plus six test files and 650 net code lines. Allow two
test configuration files and 60 net configuration lines, plus five
documentation files and 250 net documentation lines. Exclude this plan from all
counts. Revisit the scope with the maintainer before exceeding any limit,
changing a public contract or accepting an unexplained discrepancy. Stop a
comparison if two repeat captures of a static target disagree outside a
documented cursor exclusion. Preserve the failure and diagnose it first.

## Risks

Electron, fonts, native title bars and rasterization can mimic CSS changes. Pin
the OS, display scale, font files, terminal dimensions, renderer and focus
before comparing images. Record differences in Chromium versions. Use native
Windows evidence for its chrome. Manual macOS review moved to #469. Linux
emulation cannot qualify native controls. PRs #416, #418 and #68 overlap the
tab, terminal or test surfaces. Check their bases before each edit.

## Milestones and verification

1. Build upstream Hyper at 2a7bb18259d975f27b30b502af1be7576f6f5656,
   pre-migration Velocetty at a86a13ac00d13b29c703f67f4bb0d6064dfd2d23 and
   current Velocetty at ad98391902a042a51672df157f57a1e801bf0d3e. Use
   `git donkey <reference-branch> <sha>` and the package manager declared by
   each revision. Record build commands, dependency exceptions and exact
   versions. Launch the real applications with distinct fresh homes.
2. Capture factory defaults, then repeat with matched settings and deterministic
   shell text. Compare focused and inactive windows, single and overflowing
   tabs, hover and close states, splits, search, notices and preferences. Save
   paired screenshots, pixel differences, bounding rectangles, resolved CSS and
   font metrics with revision and scenario identifiers. Record each
   discrepancy, impact, provenance, cause and disposition. Treat a change
   already present before #59 separately from a migration regression.
3. For each unintended difference, add a failing structural or computed-style
   assertion in the Electron harness. Test the real selector cascade, then
   correct the owning module. Re-run the failing test and paired captures.
   Include a seeded negative control. Check focus indicators and keyboard
   access. Keep the default horizontal tabs distinct from #416's optional rail.
4. Run `bun fmt`, `make all`, `bun test --isolate`, Markdown lint, Nixie and
   `git diff --check`. Repeat native scenario captures. Publish a draft with
   the discrepancy register and reviewable evidence. Identify any platform
   lacking evidence. Do not merge.

## Progress

- [x] 2026-12-26 19:27 UTC. Verify upstream and pre-migration references.
- [x] 2026-12-26 20:09 UTC. Record approval, review overlap and create
  isolated Hyper and pre-migration worktrees at the pinned revisions.
- [x] 2026-12-26 21:08 UTC. Build and launch all three pinned Linux
  applications with matching Electron, native PTY and generated V8 snapshots.
  Capture fresh-home factory state at 450 × 317 and controlled 900 × 600.
- [x] 2026-12-26 21:15 UTC. Audit controlled scenarios: 18 first-lane
  captures plus corrected search, narrow overflow and Settings captures.
  Repeated static single-window screenshots match exactly after cursor
  exclusion. Classify measured migration drift and intentional controls.
- [x] 2026-12-26 21:26 UTC. Correct the shared CSS processing fault, retain
  CSS Module scoping, and pass the production bundle and packaged Electron
  computed-style tests, including a removed-stylesheet negative control.
- [x] 2026-12-26 22:00 UTC. Probe 800 × 600, 1280 × 800 and 1920 × 1080
  logical layouts, tab switching and focus, right and nested down splits, pane
  close, Settings, F11 and a synthetic in-app notification. Record Linux Xvfb's
  inability to remove focus or change fullscreen viewport. Classify the
  remaining observed differences in the scratch register.
- [x] 2026-12-26 22:09 UTC. A second red packaged test found the accessible
  vertical split divider collapsed to zero height. Restore its containing pane
  height and confirm a 430 CSS px divider against the pre-migration measurement
  at 900 × 600.
- [x] 2026-12-26 22:17 UTC. Complete ordered local gates: `make all`,
  `bun test --isolate`, Markdownlint, Nixie, diff check and CodeScene. Both
  full Electron lanes pass: fast 9/9 and deep 4/4.
- [x] 2026-12-28. Publish the discrepancy register and Linux comparison.
- [x] 2026-12-28. Observe the packaged Windows app locally through focused,
  blurred, fullscreen and restored states; retain app-chrome crops in scratch.
  The first probe did not establish blur; the second used an app-owned helper
  window and confirmed the main window lost focus.
- [x] 2026-12-28. Add native packaged focus and fullscreen observation to the
  existing macOS and Windows build jobs. The Linux Xvfb probe passed.
- [x] 2026-12-28. Inspect the
      [native CI run at 802c8edd](https://github.com/leynos/velocetty/actions/runs/52333079924).
  Windows artefact `18066616475` and macOS artefact `18066362272` both record
  900 × 600 focused and blurred, 1024 × 768 fullscreen and 900 × 600 restored.
  The four crops per platform cover 69 and 35 CSS pixels of application chrome
  respectively. They exclude the operating system's window decorations. Both
  build jobs passed.
- [x] 2026-12-28. Record the maintainer’s Windows observation. The windowed
  Maximize glyph was absent. Restore remained visible when maximized.
- [x] 2026-12-28. Confirm the corrected Maximize glyph in the Windows
  capture at `f209fa1b` before and after fullscreen.
- [x] 2026-12-28. Defer manual macOS validation to
  [#469](https://github.com/leynos/velocetty/issues/469). The maintainer
  classified macOS support as best effort. This follow-up does not block #351
  or #449. Keep the existing automated macOS observations.

## Surprises & discoveries

The first Velocetty documentation commit is 6b96b9e1. Its parent is still
available in vercel/hyper. The parent of af0dc0e6 is a configuration change, so
the renderer there predates the CSS Modules conversion.

The Linux host has no executable Yarn shim. The installed Corepack's Windows
shell wrapper has CRLF line endings; invoking its JavaScript entrypoint with
Linux Node runs the revision's Yarn 1.22.22 without changing repository files.
PR #68 has two published commits through 9e6c666f, while its owner's local
worktree has further unpublished commits. Its published deep test checks the
new-tab theme and retained terminal compatibility classes, not paired Hyper
geometry. PR #416 adds an optional vertical rail; it does not change the
default horizontal tab comparison. PR #418 changes xterm packages on a stack.

The first upstream Hyper build produced webpack output but TypeScript stopped
on missing `app/node_modules` after scripts were intentionally skipped at
install. Install the locked app dependencies separately under Node 20. Current
Velocetty built with the matching #223 Bun lockfile dependencies, but packaging
needs both V8 snapshot files; the initial staged copy included only
`snapshot_blob.bin`. Both files were copied from the #333 worktree with the
same Bun lockfile and Electron version, and the current app packaged
successfully. A first launch with `ELECTRON_IS_DEV=0` mounted only the packaged
current app; the two development builds timed out before renderer mount. The
next probe will use `ELECTRON_IS_DEV=1` and preserve DOM and process
diagnostics. Both builds needed their renderer-external modules staged beside
the bundled HTML. Once each revision had its own V8 snapshots and native PTY,
all three packaged applications mounted successfully.

A first current-app screenshot looked unstyled because the shell inherited the
long worktree path and painted over the 450-pixel-wide chrome. Giving each
application the same fresh-home working directory restored a comparable prompt.
The corrected search shortcut on Linux is Ctrl+Shift+F, as recorded in each
revision’s keymap; Ctrl+F did not exercise the search overlay.

The original current production CSS contained 14 literal `@apply` directives
and one `@tailwind utilities` directive. The browser ignores these at-rules.
The result is visible in tab borders and close controls, the split divider, the
search panel position and narrow overflow. The renderer build wrapper calls an
asynchronous PostCSS setup without awaiting it; its old config also passes
Tailwind v4 directly as a PostCSS plugin, which throws an explicit error
requiring `@tailwindcss/postcss`. This is a build-time dependency and therefore
crossed the approved plan’s dependency-change tolerance. The maintainer
approved the build-time dependency and asynchronous handler fix on 2026-12-26.
PostCSS initially emitted ordinary `css` for CSS Modules; this removed their
JavaScript class maps. The wrapper now restores esbuild's `local-css` loader
after PostCSS transforms a module. Each of the four modules using `@apply`
declares `@reference "tailwindcss"` for Tailwind v4 utility resolution without
duplicating global output.

The corrected production bundle has zero literal `@apply`, `@tailwind` or
`@reference` directives and no esbuild warnings. In packaged Electron at 900 ×
600, pre-migration and corrected current tab widths both measure 352 px for two
tabs and 47 px for seven tabs at 450 × 317. Before correction, the current
widths were 369 px and about 300 px respectively, with earlier tabs sent
offscreen. Static repeated captures are pixel identical for all three revisions
after hiding the animated cursor. The first 100 px of pre-migration versus
current screenshots improved in mean absolute RGB error: two tabs 5.272 to
1.980; hover close 5.294 to 0.513; split 5.366 to 0.528; search 10.039 to
0.547; narrow overflow 4.718 to 1.018. Remaining pixel differences include
intentional Golden Path tab prefixes and added search controls. Captures and
measurements are in the expiring scratch evidence. The
[paired chrome comparison](../evidence/issue-351-chrome-comparison.png) shows
the pre-migration reference, the original bundle and the corrected bundle at
the same viewport for representative states.

An interaction probe exercised tab switching, keyboard focus, vertical and
nested horizontal splits, pane close, Settings, logical window resizing and an
in-app notification. The vertical and horizontal split dividers each measure 11
CSS px in their resize dimension. Xvfb kept `document.hasFocus()` true after a
main-process blur request, and F11 did not change the viewport; native
unfocused/fullscreen chrome remains unqualified. The first fast E2E run failed
its keybinding replacement assertion under high disk contention. The same
assertion passed on the pinned unmodified baseline, then in isolation on the
corrected branch; the full fast lane passed 9/9 on rerun without a keybinding
edit. The deep lane passed 4/4.

The new packaged window-state probe confirmed why Xvfb cannot qualify native
fullscreen appearance: one run reported `BrowserWindow.isFullScreen()` true
while the viewport remained 750 × 500 CSS px; the next reported 1067 × 853.
Both runs exercised focus and blur with an app-owned helper window. The test
requires a viewport transition on macOS and Windows, while recording Linux
geometry without making that transition an Xvfb acceptance condition.

The split audit found a separate defect: the migrated divider is an accessible
`hr`, and Tailwind Preflight sets `hr { height: 0 }`. The pre-migration `div`
divider measured 11 × 430 CSS px at 900 × 600. The corrected divider now
measures 11 × 430 CSS px; a seeded zero-height rule collapses it to 11 × 0. The
packaged regression test failed at zero height before the CSS fix and passes
after it. The test keeps the `hr` role and keyboard access intact.

### Notification and search controls on 28 December 2026

Using the same four builds, repeat each target twice with factory settings and
with fixed terminal settings. The first packaged assertions exposed a 37.62 ×
16 CSS px badge where the pre-migration badge measured 57.71 × 31.16. The
unlayered reset removed the padding and margin. The component now uses
unlayered module rules and the configured UI font. The search field inherited
12 px text and a 16 px line height. Restoring native typography returned it to
13.33 px and normal line height. The migrated corner radius was 4 px. Restoring
2 px removed the remaining 163 differing search pixels. Each new assertion
failed against the earlier package before passing on the repair.

At renderer zoom 1.2, locator screenshots clipped search and captured only
black pixels for the badge. Discard those images. Measure full-window captures
using the ratio of screenshot width to viewport width. A transient resize
notification covered the old search panel. Hide notification indicators only
during the search captures in all four builds. Remove that rule before sending
the synthetic badge. Require a non-blank region and equal repeated pixels. Both
settings passed for every build. At `dc805373`, all 69 × 37 badge pixels and
all 381 × 43 search pixels matched `a86a13ac` on Linux Xvfb.

The packaged input nevertheless used Arial when the profile requested serif.
After retaining native size and line height and inheriting the UI family, the
same test observed serif at launch and monospace after a live edit. Under
factory and fixed settings the badge still matched exactly. The search field
kept its dimensions. The 484 differing pixels were confined to the text between
x offsets 11 and 68 and y offsets 15 and 30. Preserve this difference so the
input honours the configured font. The comparison sheet includes both input
variants. These observations do not assess native window chrome.

## Decision log

- On 28 December 2026 the maintainer approved a fifth documentation file
  for the users’ guide. Explain the search box and notification badge font
  choice, fallback and live reload. All other limits remain unchanged.

- On 28 December 2026 the maintainer approved four documentation files for
  the two guides, the comparison image and the spelling correction. The
  existing code, test, configuration and line limits still apply. Record
  measured badge and search corrections in this plan. Use the shared fork
  revision for Hyper to avoid importing later upstream changes. Use the parent
  of #59 to distinguish fork drift from CSS conversion. Leave #68's working
  copy untouched. The maintainer approved `@tailwindcss/postcss` and the
  asynchronous handler fix on 2026-12-26. Retain uncorrected screenshots and
  bundle excerpts as the red baseline. Use a production bundle test and a
  packaged computed-style test with a removed stylesheet negative control to
  catch both unresolved CSS and lost class maps.

## Conformance basis

Issue #351 governs visual fidelity. Roadmap items 1.4.16 to 1.4.19 and 9.2.4,
ADR-0002 through ADR-0005 and ADR-0010, the product requirements, design,
developers' guide and migration plans govern styling, test lanes and the
intentional Settings surface. Issue #290 and the approved #250 plan delimit the
supported styling contract. Compare default horizontal tabs separately from the
optional rail in issue #416. Preserve #68's existing coverage. The milestone
evidence below must explain every material difference before a visual claim is
made.

## Verification plan

Record the revision, package manager, Electron, Chromium and xterm versions,
font files, display size and scale, configuration, shell fixture and capture
command beside each screenshot. Compare two repeated static captures per
scenario; stop if they differ outside a documented cursor exclusion. For each
confirmed migration defect, capture the pre-fix failure, correct the owning
style and capture the passing assertion and paired images. The final gates are
the milestone-4 commands above, plus the repository's ordered local gates and
both packaged E2E lanes. Keep all intermediate evidence in the expiring
`velocetty.scratch/evidence/issue-351-hyper-fidelity` task.

## Outcomes & retrospective

Reference selection, build and controlled Linux launch are complete. The
CSS-processing fault is corrected and its focused production bundle and
packaged Electron tests pass. The corrected local fast and deep E2E lanes pass.
Windows CI verified the corrected Maximize glyph at `f209fa1b`. Manual macOS
validation moved to #469. The Linux Xvfb capture cannot represent native window
controls. The local gates at that revision passed with 1,685 isolated tests,
ten skips, four deep Electron tests and nine fast Electron tests. The proofs,
Markdown lint, Nixie, diff check and CodeScene also passed.

## Discrepancy register and review evidence, 28 December 2026

The [comparison sheet](../evidence/issue-351-chrome-comparison.png) records
four fresh launches with a synthetic Bash prompt and title. Each row shows the
hovered tab, split search and seven-tab overflow. The middle of each search
window is omitted so both the top and bottom edges are visible. The last row of
the original comparison shows full-height central strips. Its third strip
deliberately restores the zero-height rule on the otherwise corrected renderer
to isolate CSS-06.

| ID     | Observation                                                                                                                                                                                                 | Classification and disposition                                                                                        |
| ------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| CSS-01 | Two tabs at 900 × 600 measured 369 and 368 CSS px in the original audit. With the shorter fixture title the first measured 362 px. After correction both round to 352 px, as in Hyper and before migration. | Regression. Process Tailwind utilities and preserve local class maps.                                                 |
| CSS-02 | The misplaced close icon overflows its tab. The corrected hover crop shows a small centred cross and the tab boundary.                                                                                      | Regression. The CSS-01 repair restores absolute positioning.                                                          |
| CSS-03 | Search fell to the bottom of the right pane. Its corrected absolute offset is 4 CSS px from the top.                                                                                                        | Regression. Apply the same build repair to search.                                                                    |
| CSS-04 | At 450 × 317 the original first tab started at −1727 CSS px and spanned 301 px. All seven corrected tabs fit at 47 px each.                                                                                 | Regression. Restore the flex utilities through CSS-01.                                                                |
| CSS-05 | Split chrome drifted with the missing utilities. The earlier header error fell from 5.366 to 0.528 mean absolute RGB units.                                                                                 | Regression. Retain the shared CSS-01 repair.                                                                          |
| CSS-06 | With Preflight the accessible divider shrank from 11 × 430 to 11 × 0 CSS px. Explicit height restores 11 × 430.                                                                                             | Regression. Keep the accessible separator and verify both ends after resize.                                          |
| CSS-07 | The badge shrank from 57.71 × 31.16 to 37.62 × 16 CSS px when the reset removed spacing.                                                                                                                    | Regression. Restore module spacing. Both settings match the 69 × 37 reference crop.                                   |
| CSS-08 | The search field inherited 12 px text and a 4 px radius. Resetting the font also selected Arial despite the configured family.                                                                              | Regression. Restore native metrics and a 2 px radius. Retain configured text. The 484 changed pixels are intentional. |
| DIV-01 | Golden Path prefixes, search controls and the Settings tab differ from Hyper.                                                                                                                               | Intentional. Preserve keyboard operation and Velocetty features.                                                      |
| RT-01  | Text antialiasing varies across Chromium releases.                                                                                                                                                          | Runtime difference. Pin geometric assertions and use text-free raster crops.                                          |
| ENV-01 | Xvfb did not yield an unfocused window or real fullscreen transition.                                                                                                                                       | Windows state checks and Maximize capture passed. Manual macOS review moved to #469.                                  |

### Measurements behind the register

For CSS-07 and CSS-08 see
[the control runs and pixel bounds](#notification-and-search-controls-on-28-december-2026).
The single-terminal screen measured 712.99 × 426.99 CSS px in all four
captures. Its top left moved as follows in the 750 × 500 viewport.

| Capture       | Left (CSS px) | Top (CSS px) |
| ------------- | ------------: | -----------: |
| Hyper         | 14.99         | 46.98        |
| Pre-migration | 14.83         | 46.82        |
| Uncorrected   | 14.00         | 45.99        |
| Corrected     | 14.83         | 46.82        |

The Linux interaction probes measured matching first-tab widths on the
pre-migration and corrected builds, rounded to two decimals.

| Requested window | CSS viewport | First tab (CSS px) |
| ---------------- | ------------ | -----------------: |
| 800 × 600        | 667 × 500    | 310.01             |
| 1280 × 800       | 1067 × 667   | 510.01             |
| 1920 × 1080      | 1600 × 900   | 776.68             |

At the largest size the corrected build exposed one labelled resize control
after a right split, two after splitting down and one after closing a pane. The
earlier build lacked that label, so its zero count cannot establish a missing
divider. Opening Settings increased the corrected tab count from two to three.
The probe found no tab panel by role in either Settings sample. Neither the
count nor that selector establishes terminal isolation. Screen bounds alone
leave cell metrics, rows, columns, selection and scrollbar behaviour unverified.

The
[hosted run at 184474d7](https://github.com/leynos/velocetty/actions/runs/52336367923)
recorded focus, blur, fullscreen and restore. The first tab started at 77, 77,
0 and 77 CSS px on macOS (artefact 18066254156) and 1 CSS px in all four
Windows samples (18066359953). Both viewports returned to 900 × 600 after 1024
× 768. Masked crops exclude native window controls. The later Windows check
below adds a direct capture of the application-owned Maximize icon.

### Capture provenance

| Renderer source    | Electron | Chromium       |
| ------------------ | -------- | -------------- |
| Hyper 2a7bb182     | 22.3.25  | 108.0.5359.215 |
| Velocetty a86a13ac | 40.2.1   | 144.0.7559.111 |
| Velocetty ad983919 | 45.2.1   | 156.0.8078.75  |
| Corrected 5ef677bd | 45.2.1   | 156.0.8078.75  |

The xterm dependency is 5.3.0 for Hyper, the recorded pre-migration install and
the corrected branch's Bun lockfile. The pre-migration and current package
manifests declare `^5.3.0`; the screenshots did not record a runtime query of
the loaded xterm module. The recorded host font match is
`AdwaitaMono-Regular.ttf: "Adwaita Mono" "Regular"`. Its full path, file hash
and the actual glyph fallback used by each Electron process were not recorded.
The scenario JSON records computed CSS font families for the header and
`.xterm`, not resolved font files. Those limits apply to every capture below.

The scratch task `velocetty.scratch/evidence/issue-351-hyper-fidelity` contains
the original screenshots and measurements. Each screenshot named in the JSON
records is a separate capture. The table maps every scenario in the final
comparison set to its revision, xterm evidence and capture script; the same
scenario names in `scenarios-second.json` identify the pre-fix comparison set.

| Source and xterm evidence                                                       | Per-capture PNG names in the final set                                                                            | Measurement record           |
| ------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- | ---------------------------- |
| Hyper `2a7bb182`; manifest 5.3.0                                                | `hyper-2a7bb182-{single-a,single-b,two-tabs,hover-close,split,search,narrow-overflow}-split-fixed.png`            | `scenarios-split-fixed.json` |
| Pre-migration `a86a13ac`; install log 5.3.0                                     | `premigration-a86a13ac-{single-a,single-b,two-tabs,hover-close,split,search,narrow-overflow}-split-fixed.png`     | `scenarios-split-fixed.json` |
| Corrected current renderer, baseline `ad983919` plus `5ef677bd`; lockfile 5.3.0 | `current-ad983919-{single-a,single-b,two-tabs,hover-close,split,search,narrow-overflow,settings}-split-fixed.png` | `scenarios-split-fixed.json` |

The uncorrected current captures have the same source prefix and scenarios with
`-second.png` instead of `-split-fixed.png`; Hyper and pre-migration were also
recaptured in that set. The first six scenarios in each set recorded a 750 ×
500 CSS px viewport and device pixel ratio 1.2 after a 900 × 600 native-pixel
window request. `narrow-overflow` and `settings` recorded 375 × 264 CSS px
after a 450 × 317 request. The capture script `capture-scenarios.cjs` launches
each packaged Linux binary with a fresh home, `--disable-gpu` and X11, hides
the animated cursor, then takes these scenarios in order.
`capture-split-fixed.log` records the final run from 22:09:11 to 22:09:41 UTC
on 26 December 2026 and lists every completed scenario.

The exact shell invocation, including any `CAPTURE_SUFFIX`, `RECORD_NAME` or
Xvfb arguments used for the historical screenshot runs, was not preserved in
the logs. The script source and output records establish the capture sequence,
not that invocation. The commands below are a repeat procedure for the
checked-in regression fixtures; they are not claimed as the historical
comparison-sheet capture command. The Linux Xvfb records do not establish
native macOS or Windows chrome, an unfocused window, or a real fullscreen
transition.

The original renderer came from the Linux package staged for #405, whose
packaging changes leave the ad983919 renderer and PostCSS code unchanged. Each
run used a disposable home, Xvfb at 1280 × 1024, X11, software rendering,
factory styles and Linux zoom 1.2. The 900 × 600 viewport gives 750 × 500 CSS
pixels. The synthetic title was `fixture`. Open a second tab with Ctrl+Shift+T,
hover it, split with Ctrl+Shift+D, then open search with Ctrl+Shift+F. Close
search, resize to 450 × 317 and open five more tabs. The sheet uses native
screenshot pixels. Original measurements above used the longer factory title.

The corrected package also reloaded `borderColor` from `#114477` to `#773311`
in a running two-tab window. Both widths stayed at 351.68 and 351.54 CSS px.
Restarting the same profile and launching the development Electron entry
retained the new colour and widths. The same two-tab probe also passed with a
separate renderer built using `createRendererBuildOptions('development', …)`
and launched through the development entry.

### Reproduce and review the Linux baselines

Build and stage the application with its matching native modules, then run

```sh
bun run build
bun bin/run-electron-builder.mjs --dir
xvfb-run -a -s '-screen 0 1280x1024x24' bun run test:e2e:deep:run renderer-css-fidelity --repeat-each=2
```

The Linux PR job runs this packaged scenario once. It uses the checked-in
Playwright fixtures without building historical applications. The 48 × 43 hover
crop and 22 × 128 divider crop come from 5ef677bd with the GPU disabled, device
scale one and the default Linux zoom. Two independent runs matched at zero
pixel tolerance. With the default 640 × 480 Xvfb screen the hover crop differed
by 13 pixels. That display cannot contain the requested 900 × 600 viewport. Use
a 1280 × 1024 display to repeat the comparison. The negative control collapses
the divider and requires the split crop to differ. The test also measures the
divider against its pane at 900 × 600 and 780 × 480, then checks seven tabs at
450 × 317.

Review a failing expected, actual and difference image in the Linux artefact
before changing a fixture. For an intentional change, document the affected
register entry, repeat the comparison against Hyper and pre-migration
Velocetty, and obtain visual approval. Run the focused command with
`--update-snapshots` instead of `--repeat-each=2`, inspect both images, then
repeat twice without the update flag. The Windows glyph check is recorded
below. Manual macOS acceptance belongs to
[issue 469](https://github.com/leynos/velocetty/issues/469).

### Local Windows window-state observation

The maintainer reviewed the second local Windows run in
`velocetty.scratch/evidence/priority-dec28/449-win`. It used the unpacked
packaged build artefact `18016087205` from PR head `0c578ca7`, with
`ELECTRON_IS_DEV=1` and `RUN_E2E=1`; no installer was run. The development
startup flag avoided production CLI and SSH initialization. An isolated profile
and an app-owned second window supplied the blur test. The temporary Windows
process directory was removed after the run.

The retained `windows.log` reports two tabs and a 900 × 600 CSS px viewport in
the focused, unfocused and restored states. `BrowserWindow.isFocused()` was
true, false and true respectively; `isFullScreen()` was true only in the
fullscreen state, whose viewport measured 2560 × 1440 CSS px. On restoration
the viewport returned to 900 × 600. The app-chrome images `focused.png`,
`unfocused.png` and `restored.png` all have SHA-256
`3ff555867a89eecb4a31fcb496b6261b76a3e9e818dafeca2f7adc3352d9345d`. The
screenshot crops cover the app header and tabs, not the desktop or native title
bar. These local observations do not establish macOS behaviour or CI
repeatability. The new packaged test records state, numeric geometry and masked
app-header crops on both macOS and Windows CI, and uploads partial evidence
even when an assertion fails.

## CI scope after roadmap task 9.2.3

The full deep suite keeps the schedule, dispatch and release-branch triggers
recorded in roadmap task 9.2.3. Pull requests additionally run the packaged
renderer CSS fidelity check on Linux. This focused check uses the same Xvfb
geometry as the full suite. The Windows and macOS window-state probes run
separately and upload their own evidence.

## Windows Maximize glyph

The maintainer ran the x64 build from artefact `18067438018` at `184474d7`. The
blank button between Minimize and Close was an application SVG. The windowed
symbol used a masked shape inside the external sprite. Restore used a direct
path. Replace only the Maximize shape with a hollow 10 × 10 square in the
current foreground colour.

The same packaged Linux test measured zero foreground pixels with the old
symbol. Two independent builds with the direct path passed before and after
fullscreen. Both produced the same normalized button crop. The test converts
CSS bounds through the Electron zoom factor before capturing the button. At
120% zoom an unadjusted screenshot missed the button. Counting the entire crop
also mistook the window border for a painted glyph. Compare the central 16 × 16
pixels against the hollow centre and require at least 20 contrasting pixels.

The
[Windows job](https://github.com/leynos/velocetty/actions/runs/52360313566/job/161950283520)
at `f209fa1b` passed both glyph assertions. Inspection of the
[Windows archive](https://github.com/leynos/velocetty/actions/runs/52360313566/artifacts/18077287675)
confirmed an outlined square in the focused header and restored button crop.
The viewport measured 900 × 600 before and after 1024 × 768 fullscreen. The
SHA-256 digest of `maximize.png` was
`32c5dde9db4c9688c741fdf410e66e83d9e5358e76d0e00729e1caf4fb58615b`.

## Linux terminal and Settings captures

On 28 December the maintainer approved eleven synthetic PNG captures and one
sanitized measurement record outside the five-file documentation allowance. The
[capture directory](../evidence/issue-351-terminal/)
contains one image from each identical pair. The
[measurements](../evidence/issue-351-terminal/measurements.json) record the
comparisons for Hyper `2a7bb182`, pre-migration Velocetty `a86a13ac` and
corrected Velocetty `f209fa1b`.

Linux Xvfb at device pixel ratio 1 produced a 95 × 46 grid in all three builds.
The terminal, selection and scrollback crops matched between the two Velocetty
builds. Hyper differed in text rasterization. Only the corrected build offers
in-app Settings. Opening it focused search and kept the terminal mounted.
Returning preserved the first visible line, grid and selected text `ALPHA`. The
requested scale of 2 still reported 1, so this run provides no high-density
display evidence.
