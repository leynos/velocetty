# Glyph atlas turnover

Use the [filmstrip environment](synchronized-filmstrip.md) and a fresh output
directory. For example, run

```bash
xvfb-run -a bun test/replay/atlas.ts "$OUT" "$ENTRY" "$ELECTRON" webgl
```

Repeat with dom on the fallback build. Append --stress for ten cycles instead
of two. Keep the same font packages, DejaVu Sans Mono at 14px, Unicode 11 and
scale factor. A missing emoji font can give a stable missing glyph. Inspect the
reference before interpreting a match as glyph coverage.

The first row stays fixed while 32 pages vary Braille colours, quadrant and box
shapes, combining marks, CJK and emoji. Each cycle explicitly clears the
texture atlas and returns to the original page. The last also exceeds the
one-context limit. Open a second tab before the reference to keep the tab bar
from shifting the image. A changed screenshot or width vector fails
independently of the END cursor check at column 3, row 17 (zero-based).

The JSON records grid dimensions, add-on events and process working sets in
KiB. Events cover the initial add-on only. Canvas additions measure allocation,
not eviction. The DOM renderer has no atlas. Compare working sets over longer
runs before drawing conclusions about retained memory.

Linux Xvfb with SwiftShader on 5.5 recorded eight canvas additions and matching
return images on WebGL. Both DOM returns also matched. Physical GPU and
platform font differences still need separate qualification.
