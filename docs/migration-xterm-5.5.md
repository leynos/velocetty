# Migrating xterm imports for Velocetty 4.0.0

The 5.5 checkpoint introduced the `@xterm` scope. The experimental xterm.js 6.0
checkpoint bundles seven add-ons with the terminal package and uses the
built-in DOM renderer in place of the Canvas add-on. The legacy `xterm` and
`xterm-addon-*` packages are no longer provided in this checkpoint. The package
change needs no configuration edits.

## Updating a plug-in

Plug-ins that import terminal types must use `@xterm/xterm`. Import add-on
types from the corresponding `@xterm/addon-*` package. For example, a plug-in
that uses the search add-on can import both types without loading another
terminal implementation.

```typescript
import type {Terminal} from '@xterm/xterm';
import type {SearchAddon} from '@xterm/addon-search';
```

Update the plug-in's development dependencies and lockfile together. Use the
[scoped package versions](velocetty-hyper-codebase.md#xtermjs-core) and
type-check the plug-in against the new imports. Follow the
[6.0 smoke procedure](xterm-runtime-smoke.md#scoped-60-application-checkpoint)
to check the application and its add-ons.

## Checking text alignment

The package checkpoint retained Canvas. Issue #320 replaces that fallback with
the built-in DOM renderer. Plug-ins should handle `DOM` in place of `Canvas` in
renderer diagnostics. With Unicode 11 selected on Canvas, a colour change
between `A` and U+0600 can advance the cursor one column further than in 5.3.
See the [users' guide](users-guide.md#terminal-rendering-in-400) for the
observed difference and [ADR 018](adrs/adr-0018-scoped-xterm-55.md) for the
decision.

## Cursor movement callbacks

Treat `row` and `col` from `onCursorMove` as viewport-relative. Scrolling
changes the reported row. Treat `x` and `y` as CSS-pixel offsets within the
rendered `.xterm-screen`, measured at the current zoom. A pending-wrap column
is clamped to `cols - 1`. The callback is skipped when the cursor is outside
the visible rows or the grid is detached or has zero width or height.

## Terminal selections

The xterm.js 6.0 checkpoint can clear selections during a resize. Velocetty
tries to restore a cleared selection if the original text and cells still
match. To keep resizing responsive, it tracks up to 1,024 rows including
wrapped lines. Copy longer selections before resizing.
