# Architectural decision record (ADR) 018 for scoped xterm.js 5.5 packages

## Status

Proposed for [issue 319](https://github.com/leynos/velocetty/issues/319) in
[pull request 418](https://github.com/leynos/velocetty/pull/418).

## Date

2026-12-29.

## Context and problem statement

Velocetty needs to distinguish the effects of changing the terminal packages
from the effects of replacing the Canvas fallback. Changing both in the same
revision would make a rendering difference harder to attribute.

## Decision drivers

- Keep a build that can run the 5.3 replay inputs with the same renderer
  policy.
- Avoid loading two terminal implementations through different package names.
- Give plug-in authors an explicit migration path for TypeScript imports.

## Requirements

Keep Canvas as the fallback, allocate WebGL through the existing context pool,
and retain the Unicode 11 width provider. Exercise the add-ons under the
application's content security policy.

## Options considered

Keeping the legacy names would leave the scoped imports untested. Moving
directly to xterm.js 6 would combine the package and fallback changes. A
separate 5.5 checkpoint lets the same inputs run on Canvas before and after the
package change.

## Decision outcome

Use `@xterm/xterm` 5.5.0 and the eight compatible scoped add-ons listed in the
[technical specification](../velocetty-hyper-codebase.md#xtermjs-core). Move
imports, CSS, typings, renderer aliases, snapshot lists and test doubles
together. Keep the [plug-in migration](../migration-xterm-5.5.md) separate from
later changes to rendering policy.

## Migration and validation

Check the package family with `test/unit/xterm-package-family.test.ts`. Run the
[application smoke checks](../xterm-runtime-smoke.md#scoped-55-checkpoint)
and compare replay results on matching renderers. Preserve the original 5.3
cell signatures separately from version-specific screenshot references.

## Known risks and limitations

The selected width provider remains Unicode 11, but a styled U+0600 advances
the cursor differently on 5.5 Canvas. The
[width comparison](https://github.com/leynos/velocetty/pull/419) tracks the
difference. The package change also requires plug-ins that import terminal
types to update their dependencies.

## Addendum on renderer fallback, 2026-12-29

The
[issue #320 design addendum](../velocetty-design.md#rendering-webgl-only-for-visible-panes)
replaces the Canvas fallback used for the scoped package checkpoint with
xterm.js's built-in DOM renderer. The package selection and migration decision
above remains the record for issue #319.

## Experimental 6.0 checkpoint, 29 December 2026

For [issue #321](https://github.com/leynos/velocetty/issues/321), evaluate
xterm.js 6.0 with the DOM fallback already established by #320. Keeping that
fallback fixed lets the replay distinguish package changes from renderer
changes. Bundle the core and its seven add-ons together so plug-ins and the
terminal operate on one runtime. Use the public buffer and rendered grid for
cursor geometry. Restore a selection only when its identity survives resize.

This experiment leaves the 5.5 decision above proposed. The comparison in
[#322](https://github.com/leynos/velocetty/issues/322) governs promotion. Keep
the earlier checkpoints available for comparison and rollback.

### Progress addendum, 29 December 2026

The optional OSC 9;4 change in #323 adds `@xterm/addon-progress` to the
renderer bundle. With this change the core ships with eight scoped add-ons.
