# Restore measured Hyper visual fidelity

Status: APPROVED, locally verified; native review pending. The user explicitly
approved this plan on 2026-12-26; the execution assignment was handed to this
worktree. This living plan covers issue #351.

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
test configuration files and 60 net configuration lines, plus two documentation
files and 250 net documentation lines. Exclude this plan from all counts.
Revisit the scope with the maintainer before exceeding any limit, changing a
public contract or accepting an unexplained discrepancy. Stop a comparison if
two repeat captures of a static target disagree outside a documented cursor
exclusion. Preserve the failure and diagnose it first.

## Risks

Electron, fonts, native title bars and rasterization can mimic CSS changes. Pin
the OS, display scale, font files, terminal dimensions, renderer and focus
before comparing images. Record differences in Chromium versions. Use native
macOS and Windows evidence for their chrome. Linux emulation cannot qualify
native controls. PRs #416, #418 and #68 overlap the tab, terminal or test
surfaces. Check their bases before each edit.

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
- [ ] Verify native surfaces and publish the evidence with the draft.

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

The split audit found a separate defect: the migrated divider is an accessible
`hr`, and Tailwind Preflight sets `hr { height: 0 }`. The pre-migration `div`
divider measured 11 × 430 CSS px at 900 × 600. The corrected divider now
measures 11 × 430 CSS px; a seeded zero-height rule collapses it to 11 × 0. The
packaged regression test failed at zero height before the CSS fix and passes
after it. The test keeps the `hr` role and keyboard access intact.

## Decision log

Use the shared fork revision for Hyper to avoid importing later upstream
changes. Use the parent of #59 to distinguish fork drift from CSS conversion.
Leave #68's working copy untouched. The maintainer approved
`@tailwindcss/postcss` and the asynchronous handler fix on 2026-12-26. Retain
uncorrected screenshots and bundle excerpts as the red baseline. Use a
production bundle test and a packaged computed-style test with a removed
stylesheet negative control to catch both unresolved CSS and lost class maps.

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
Native macOS and Windows appearance still needs review through hosted checks;
the Linux Xvfb capture cannot represent native window controls. The final
source gates verified 1,685 unit tests, 9 skipped E2E cases in the isolated
unit runner, four deep Electron tests, nine fast Electron tests and all five
Dafny proof groups. Markdownlint, Nixie, diff check and CodeScene reported no
errors. The draft PR remains intentionally unmerged while native chrome
evidence is outstanding.
