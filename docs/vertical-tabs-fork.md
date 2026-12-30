# Bundled vertical tabs fork

The bundled
[compatibility fork](../lib/bundled-plugins/velocetty-vertical-tabs/README.md)
provides a left tab rail while native vertical tabs remain open under roadmap
item 6.1.1. The default horizontal strip remains the default.

## Activate and roll back

Set `verticalTabs: true` inside the `config` object in `config.json5`:

```json5
{
  config: {
    verticalTabs: true
  }
}
```

The change applies on reload and after a restart. To return to the horizontal
strip, set the value to `false` or remove it and reload. The **Vertical tabs**
toggle under Appearance in the Settings tab edits the same value. Keep the
upstream `hyper-vertical-tabs` package out of both `plugins` and `localPlugins`
when using this fork; loading both would inject the upstream stylesheet a
second time. Neither activation nor restart downloads a package for the bundled
rail.

The rail shows terminal tabs and the singleton Settings tab in the host's tab
order. Click a title to select it, use the middle mouse button or labelled
close button to close it, and use Up or Down while a row has focus to navigate.
The New Tab button opens the existing profile menu. The active row is scrolled
into view when the active tab changes. The rail applies the same `decorateTabs`
and `decorateTab` hooks as the horizontal strip, with separate component caches
for the two layouts.

Swipe vertically to scroll the rail on a touch screen. With a mouse or pen,
drag a terminal tab by its title to move it before or after another terminal
tab. The insertion line shows the destination; holding near the top or bottom
of an overflowing rail scrolls the list. Release outside the rail or press
Escape to cancel. A small pointer movement still selects the tab normally.
Settings stays last and cannot be moved. With a terminal title focused, press
Alt+Shift+Up or Alt+Shift+Down to move it one place while keeping focus on that
title. The rail announces both the previous and new positions to assistive
technology.

Moves affect root tabs only. A split terminal's panes, active session, and
terminal processes stay with that tab. Closing one of two panes leaves the
remaining pane at the same tab position. The horizontal strip and numbered tab
shortcuts read the same root order when the rail is turned off.

## Boundaries and retirement

The rail uses the renderer tab selector and decoration hooks. The host renders
one strip at a time, and its existing terminal `ResizeObserver` refits cells
when the shared rail-width variable changes the surface box. Styling is scoped
to the rail and uses the current theme's tab foreground and background colour.
Native pinning, grouping, and session persistence belong to roadmap 6.1.1.

The [fork provenance](../lib/bundled-plugins/velocetty-vertical-tabs/README.md)
records the upstream revision, licence, and review process. When native
vertical tabs reach parity, route this opt-in to the native implementation,
check that it never activates two strips, and retire the fork.
