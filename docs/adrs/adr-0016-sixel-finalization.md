# ADR 016. Bound Sixel finalization in the renderer

## Status

Proposed for [issue 237](https://github.com/leynos/velocetty/issues/237).

## Context

The pixel budget alone does not bound cursor movement for an empty raster.
Terminal output can therefore occupy the renderer even when the add-on
allocates very little image memory.

## Decision

Load image support through `loadImages()` in `lib/utils/sixel-bounds.ts`.
Before the first write, inspect the private xterm-addon-image 0.5 handler
registry. Wrap the registered Sixel handler in place because the parser retains
its identity. Check dimensions and pixel count before finalization. Release a
rejected raster without painting or advancing the cursor. If the registry or
handler cannot be recognized, dispose of the image add-on and keep the text
terminal running.

Keep diagnostic counters local to each terminal. Bound the reported dimensions
and suppress repeat warnings. No terminal output belongs in diagnostics.

## Consequences

An empty image can no longer move the cursor. The private registry, decoder
lifetime and parser dispatch may change without a public API change. For
[#319](https://github.com/leynos/velocetty/issues/319) and
[#321](https://github.com/leynos/velocetty/issues/321), check the installed
versions against the
[upgrade checks](../developers-guide.md#sixel-image-limits) before enabling
images. Replace the adapter when the public API supplies equivalent bounds.
