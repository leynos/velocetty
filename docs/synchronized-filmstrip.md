# Synchronized update filmstrip

Build each revision's Electron test entry and use its matching binary. Run on a
quiet Linux display with Bash and DejaVu Sans Mono. Use a new output directory
for each run. For example, from the probe checkout run

```bash
xvfb-run -a bun test/replay/synchronized.ts "$OUT" "$ENTRY" "$ELECTRON" webgl 5.5
```

Choose canvas or webgl on 5.3 and 5.5, or dom or webgl after Canvas removal.
Append --stress for ten cycles. Check the actual renderer in each JSON file.
The version argument selects the expectation and must match the build.

Compare the four pictures for each control and synchronized pair at 18 columns,
after resizing to 12 and after restoring the tab. The control must expose a
clear or partial frame between stable A and READY é B. The synchronized run
splits both the clear sequence and the two bytes of é across writes. In 6.0 the
two intermediate pictures must still show A. A slow capture can cross the
one-second timeout. Repeat on an idle display before diagnosing a leak.

On Linux under Xvfb the earlier 5.3 and 5.5 builds exposed intermediate
pictures on Canvas and WebGL. The 5.5 DOM fallback also exposed a partial
update. Compare elapsed milliseconds before attributing changes to rendering.
Screenshots sample specific paint opportunities and cannot exclude a shorter
flash between samples.
