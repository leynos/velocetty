# Synchronized update filmstrip

Run the probe on a quiet Linux display with Bash and DejaVu Sans Mono. Use a
new output directory for each run. For an unpacked application, set `APP` to
the absolute path of the executable. For a development build, use the matching
Electron binary and built test entry. For example, run either command from the
probe checkout.

```bash
xvfb-run -a bun test/replay/synchronized.ts "$OUT" packaged "$APP" dom 6.0
xvfb-run -a bun test/replay/synchronized.ts "$OUT" "$ENTRY" "$ELECTRON" webgl 5.5
```

Choose `canvas` or `webgl` on 5.3 and 5.5, or `dom` or `webgl` after Canvas
removal. Append `--stress` for ten cycles. The version argument selects the
expectation and must match the build. The probe checks the active renderer
before every pair and records it as `actual` in the JSON file.

Compare the four pictures for each control and synchronized pair at 18 columns,
after resizing to 12 and after restoring the tab. Each JSON file lists the
expected and observed first line of the parser buffer, screenshot names, hashes
and elapsed milliseconds from the start of the update. The baseline has time
zero. The split clear sequence leaves an empty first line. The first byte of é
leaves `READY` followed by one space. The second byte and the final write
complete `READY é B`.

The control must expose at least one picture different from both endpoints.
With synchronized updates enabled in 6.0, both intermediate pictures must still
show `STABLE A`, even as the parser buffer changes. The final picture must
match the control and arrive before one second. A slow capture can cross this
deadline. Repeat on an idle display before diagnosing a leak.

## Packaged observations

Under Xvfb, 5.3 and 5.5 exposed intermediate pictures on Canvas and WebGL. The
5.5 DOM fallback also exposed a partial update. Version 6.0 held the initial
picture until the final write on DOM and WebGL before and after resizing and
after tab restoration. WebGL used SwiftShader software rendering. Screenshots
sample specific paint opportunities and cannot exclude a shorter flash between
samples.
