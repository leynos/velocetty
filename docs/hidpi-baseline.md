# Reproduce the Linux HiDPI baseline

Velocetty's default Linux launch on Ibara selected XWayland. With an 800 × 400
content area, the packaged terminal presented a doubled 800 × 400 bitmap.
Passing `--ozone-platform=wayland` produced a 1600 × 800 application raster and
a native-resolution terminal on the same display. Use this per-launch override
for comparison. Close the previous instance first. No change to Windows
scaling, WSLg configuration or terminal font size is needed.

## Collect a trial

Build the [Electron replay driver](baud-to-the-bone-baseline.md) with
`bun run test:e2e:prepare`. Use a Linux desktop with Bash, xprop and an
available Wayland compositor. Supply a new private evidence directory for each
run. The harness uses a disposable profile and records only a synthetic shell
session. For example, set `OUT` to a scratch task directory, then run

```sh
probe=test/replay/hidpi/run.ts
bun "$probe" "$OUT/default" default canvas
bun "$probe" "$OUT/x11" x11 canvas
HIDPI_REFERENCE_1X="$OUT/x11" bun "$probe" "$OUT/wayland" wayland canvas
```

Use the reference option only when X11 negotiated 1× and Wayland negotiated 2×.
Repeat using `webgl`, with new directories and its own reference. Check the
observed renderer in every report. A WebGL request can fall back to Canvas. Set
`HIDPI_EXECUTABLE` to the absolute path to the staged
`dist/linux-unpacked/hyper` to test the package. Verify its renderer bundle
against the development build before attributing the workspace xterm version to
the package.

Each invocation closes its own Electron process. The driver checks delivered
bytes and terminal cells independently of raster differences. Inspect
`report.json`, `cells.json` and three lossless `app-*.png` frames. The maximum
changed-pixel count between the first and subsequent captures sets the
within-run tolerance. A validated reference adds `enlarged.png` and must exceed
that tolerance. Use `HIDPI_FORCE_SCALE=1` or `2` and `HIDPI_SWIFTSHADER=1` only
for synthetic controls.

For a Windows-side comparison, set `HIDPI_HOST_CAPTURE=1`. After `ready.json`
appears, locate the unique window by its recorded title and confirm its Windows
process is WSLg's msrdc. With a per-monitor DPI-aware capture tool, record the
unobscured test surface in physical pixels. Exclude surrounding windows and
shadows. Save a lossless PNG and rename it atomically to `host.png` in that
directory within 90 seconds. Record crop offsets, window DPI and dimensions.
Compare RGB at native size, then against the deliberately doubled control.
Reject occluded captures. The driver records the host image dimensions and
digest. Pixel alignment is a separate check.

## Interpret missing evidence

The probe identifies X11 by matching the native window's process ID. An
unavailable lookup or conflicting evidence yields `unconfirmed`. The probe
accepts a Wayland buffer attachment when there is no X11 handle or another
process owns that X11 window. An ambiguous buffer count also leaves the
renderer unconfirmed. Retain these outcomes as gaps in coverage.

Live Electron runs exercise the `waitForFit` barrier in `prepareGrid`. The
setup resizes the disposable terminal before writing the fixture. Subsequent
calls to `inspectPane`, `snapshot` and `drawingBuffers` read existing state.
They must never acquire a new context or resize the terminal. The Wayland
observer detaches after measurement and records only attachment, scales and
protocol versions.

## Measurements on 28 December 2026

The development and packaged renderer bundles matched at SHA-256
`534a2f0d1f461461a10ff068ac1ca657b9b27e8530b4622f55f52bba28a1a601`. Both used
Electron 45.2.1, Chromium 156.0.8078.75 and xterm 5.3.0. The 46 × 14 fixture
requests DejaVu Sans Mono at 14 pixels. Its SHA-256 is
`b63679777ed96ed7f1ebcf884d499ed6996760141a31e4940e580961e996747f`. The
following Canvas results agreed across both entry points.

| Requested | Observed | Display scale | Zoom | DPR | Application pixels | Text layer pixels |
| --------- | -------- | ------------- | ---- | --- | ------------------ | ----------------- |
| Default   | XWayland | 1             | 1.2  | 1.2 | 800 × 400          | 735 × 294         |
| X11       | XWayland | 1             | 1.2  | 1.2 | 800 × 400          | 735 × 294         |
| Wayland   | Wayland  | 2             | 1.2  | 2.4 | 1600 × 800         | 1516 × 545        |

All six trials produced the same cell fingerprint. The three frames in each
trial were identical. The enlarged control differed by 72,368 pixels on both 2×
runs. The application sets Linux zoom to 1.2. The 800 × 400 logical window
therefore exposes approximately 667 × 333 CSS pixels. Rounding cell dimensions
separately at each scale changes the extent of the fixed grid.

Windows reported 144 DPI for the WSLg windows. The host capture used physical
pixels from the client area starting at (48, 80). For Wayland, 1472 × 600
pixels from (48, 0) in this capture matched the application at (64, 60)
exactly. For X11, 1536 × 600 pixels from (48, 0) matched the doubled
application bitmap at (32, 16) exactly. These crops exclude a lower-right
difference in the packaged Wayland capture. They establish terminal raster
behaviour only. The full window chrome needs separate qualification.

The [Wayland report](evidence/hidpi-5.3/wayland/report.json) and
[X11 report](evidence/hidpi-5.3/x11/report.json) record the packaged trials.
Each directory includes the first application frame and the host capture. The
host received an update notification after the application capture. The
comparison excludes that banner.

Ibara ran Windows build 26200, WSL 2.6.3.0, kernel 6.6.87.2, WSLg 1.0.71 and
Fedora 43 with Mesa 25.3.6. The software-rendered session advertised
wl_compositor v4, wl_output v3, wp_viewporter v1 and xdg_wm_base v1, with no
fractional-scale manager. X11 evidence came from the window owner PID. Wayland
attached buffers and reported scale 2. Manday at 4b3dada with Blood 0.0.22 also
negotiated scale 2 and allocated 2400 × 1600 buffers for its 1200 × 800 window.
This is a reference for negotiated geometry only.

The packaged Xvfb SwiftShader WebGL control used drawing buffers of 735 × 294
and 1516 × 545. Its doubled control differed by 72,268 pixels. Native GPU
WebGL, Windows at an explicitly verified 200% setting, matched Manday
typography at both scales, fractional and mixed displays, and native Linux
desktop comparisons remain open. Keep these gaps visible in #453 and #458.

## Synthetic X11 control after the probe changes

On 28 December 2026 the Electron 45.2.1 development entry ran under Xvfb with
SwiftShader selected and the Canvas renderer confirmed. Forced scales 1 and 2
yielded 800 × 400 and 1600 × 800 application images. Neither trial showed any
changed pixels between its three frames. The doubled 1× image differed from the
2× capture by 72,368 pixels. Both trials had the same terminal cell
fingerprint. This checks the comparison algorithm independently of WSLg scale
negotiation.

## Rechecking the recorded trials

The [capture manifest](evidence/hidpi-5.3/manifest.json) maps each PNG digest
to one lossless file. Repeated frames share the same file. Each cell digest
names a JSON snapshot of the fields passed to the replay fingerprint. Run
`bun test test/unit/hidpi-archive.test.ts` to check both sets independently.

The development, packaged and SwiftShader captures used eight fields per cell
(`1789ee31`). The host comparison recorded fifteen (`36f6b9af`). Compare
fingerprints within a schema. The extra cell attributes change the digest even
when the captured pixels are identical.

The revised enlargement check examines the first eight terminal rows, excluding
window chrome and the image tile. It counts mixed 2 × 2 blocks at all four
pixel offsets and takes the minimum. An exactly doubled image has a zero count
at one offset even if moved by a pixel. Rechecking the archived Wayland frame
against X11 gave 60,738 changed pixels and a minimum of 7,963 mixed blocks.
This rules out exact doubling in the text crop. It does not establish font
quality, native GPU acceleration or host compositor behaviour.

On the post-restart WSLg run, the default, X11 and Wayland development launches
requested WebGL. Electron reported WebGL disabled and all three used Canvas.
The Wayland socket was available under `/mnt/wslg/runtime-dir`. Supplying that
directory as `XDG_RUNTIME_DIR` for the probe process alone produced three
identical 1600 × 800 frames, matching the earlier Wayland application digest.
The probe observed a surface attach but could not confirm the backend
independently on this run. No global display settings changed.
