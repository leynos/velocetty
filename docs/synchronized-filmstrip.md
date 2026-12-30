# Synchronized update filmstrip

`test/replay/synchronized.ts` compares visible frames from an unbracketed
control with frames captured while xterm.js applies a synchronized update. It
also records parser text at each checkpoint. Run it manually on a quiet Linux
display with Bash, Xvfb (`xvfb-run`), Bun dependencies and DejaVu Sans Mono.
Use a new output directory for each run.

For a packaged application, set `APP` to its absolute executable path. For a
development build, supply the built test entry and the matching Electron
binary. The arguments are the output directory, `packaged` or the entry path,
the executable path, renderer, xterm.js version, and an optional `--stress`
flag. Supported renderers are `canvas` and `webgl` on 5.3 and 5.5, `dom` on 5.5
and 6.0, and `webgl` on 6.0. Supported versions are `5.3`, `5.5` and `6.0`.

```bash
xvfb-run -a bun test/replay/synchronized.ts "$OUT" packaged "$APP" dom 6.0
xvfb-run -a bun test/replay/synchronized.ts "$OUT" "$ENTRY" "$ELECTRON" webgl 5.5 --stress
```

`--stress` requests ten cycles; without it the probe runs one cycle. The
version selects the comparison expectation and must match the build. The probe
checks the active renderer before each pair and records it as `actual` in the
JSON file. It checks the terminal's input and synchronized output capabilities
against the requested generation and hashes the packaged archive or the
development renderer bundle.

Compare the four pictures for each control and synchronized pair at 18 columns,
after resizing to 12 and after restoring the tab. Each JSON file lists the
expected and observed first line of the parser buffer, screenshot names, hashes
and monotonic capture intervals in milliseconds. Each pair records its clock
origin. Subtract one second from the deadline to recover the update start. The
split clear sequence leaves an empty first line. The first byte of é leaves
`READY` followed by one space. The second byte and the final write complete
`READY é B`.

The control must expose at least one picture different from both endpoints.
With synchronized updates enabled in 6.0, both intermediate pictures must still
show `STABLE A`, even as the parser buffer changes. The final picture must
match an independently rendered B on two consecutive captures. The first image
in that pair must finish before the one-second deadline. Confirmation may
finish later. A transient match followed by a different image resets the pair.
The reference uses one complete write and must differ from the same line
without the final B glyph. The runner saves both reference images. The first
match and the confirmation bound the observation interval. They do not measure
the exact time of presentation. A slow capture can cross the deadline. Repeat
on an idle display before diagnosing a leak.

## Packaged observations

Under Xvfb, 5.3 and 5.5 exposed intermediate pictures on Canvas and WebGL. The
5.5 DOM fallback also exposed a partial update. Version 6.0 held the initial
picture until the final write on DOM and WebGL before and after resizing and
after tab restoration. WebGL used SwiftShader software rendering. Screenshots
sample specific paint opportunities and cannot exclude a shorter flash between
samples.

The [packaged results](evidence/synchronized-filmstrip/observations.json)
contain 21 pairs covering seven builds and renderer combinations at three
checkpoints each. All 15 earlier-version pairs exposed intermediate frames. All
six 6.0 pairs held the first frame. Both final observations completed within
484 ms in each synchronized run. Compare the partial write on
[5.3 Canvas][partial] with the same write on [6.0 WebGL][held].

The archive stores identical screenshots once. Look up a frame by appending
`.png` to its SHA-256 hash in the results directory. The build records identify
the checkout revision, executable, application archive and snapshot hashes. The
checkout revision alone does not establish binary reproducibility.

[partial]: evidence/synchronized-filmstrip/4370bec5e843591716c34a08372455827d124a64b331d7f3a94a5eae74d6f5e6.png
[held]: evidence/synchronized-filmstrip/6066b345bcbe5833686660301e4bf6c57046b1edd4428e0cddbbd10e49b36181.png
