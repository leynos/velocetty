# Measure Linux window chrome at native resolution

The [terminal baseline](hidpi-baseline.md) covers terminal content. This
companion probe checks the surrounding controls. Use a packaged build that
includes the CSS Modules and Tailwind repairs in #449 and the launcher in #461.
Run it on a Linux desktop with Bash and the DejaVu Sans, Serif and Sans Mono
fonts. Point `OUT` at a scratch evidence directory. Each trial creates a new
subdirectory and a disposable home.

```sh
export HIDPI_EXECUTABLE="$PWD/dist/linux-unpacked/hyper"
probe=test/replay/hidpi/chrome.ts
bun "$probe" "$OUT/default" default
bun "$probe" "$OUT/x11" x11
HIDPI_REFERENCE_1X="$OUT/x11" bun "$probe" "$OUT/wayland" wayland
```

At 2× the probe doubles the committed 1× crop as a negative control. To use a
fresh 1× run, supply its directory in `HIDPI_REFERENCE_1X`. The probe checks
the source scale, Electron version, zoom, fixture and PNG digest. On an
unfocused WSLg window, Electron may ignore window shortcuts even though the
document reports focus. Set `HIDPI_CHROME_SETUP=rpc` for layout measurements
only. This sends the same tab, split and Settings requests as the main-process
command handlers. The report names the setup path. A pass through this path
provides no evidence about shortcut handling.

For synthetic scale tests, use a virtual display large enough to contain the
physical window. Repeat at 1, 1.25, 1.5, 1.75, 2 and 2.5.

```sh
HIDPI_FORCE_SCALE=1.25 xvfb-run -a -s '-screen 0 2800x1900x24' \
  bun "$probe" "$OUT/125" x11
```

At every listed scale the first title frame must match an independent crop
pixel for pixel. The table below links the six references from the earlier
Linux software trials. The probe pins Electron 45.2.1, zoom 1.2, the fixture
digest and each image digest. A stable blur across all three current frames
therefore fails. An unsupported scale has no calibration and fails explicitly.

These comparisons apply to the recorded Linux rendering environment. A
different font build, hinting policy or graphics stack can legitimately change
the pixels. Investigate such differences before classifying a visual
regression. Review a new capture independently before changing any pin. Never
generate the expected image from the build being assessed.

## What to compare

The probe requests 900 × 600 logical pixels, keeps the Linux zoom of 1.2 and
records the reported size, device pixel ratio and physical raster. Fractional
scales allow one logical pixel of window rounding and one physical pixel of
raster rounding. At integer scales both dimensions must match exactly. Electron
captures the largest native representation without scaling it to CSS pixels.
Check the full frames alongside the title and focus crops.

- The first inactive title uses DejaVu Sans at 12 CSS pixels. Its ancestors
  must have no residual transforms or filters. The invisible close icon
  normally scales to 95% and returns to full size on hover. Both the close icon
  and menu trigger use vector assets. The terminal's vertical shift animation
  is temporary.
- The renderer chooses a smoothing preference around a device pixel ratio
  of two. Chromium reported `auto` on Linux. The comparison treats greyscale
  coverage and fractional positioning as valid and requires no coloured
  subpixels or macOS font smoothing.
- Three settled title captures establish the maximum changed-pixel count
  and minimum edge strength for that run. More than 0.1% movement invalidates
  calibration. Edge strength divides the sum of squared neighbouring channel
  differences by the sum of their absolute values. Blur must lower it. An
  enlarged bitmap can still have strong edges, so changed pixels matter too. A
  temporary CSS blur and fractional translation must fail, then the restored
  crop must pass. No font raster is shared as a universal oracle.
- The probe checks the profile menu by hit testing its first entry. It
  records terminal and Settings scroll ranges, drags the divider, verifies
  keyboard focus, opens Settings and checks the restored split position.
  Finally it reloads a light background, blue divider and DejaVu Serif UI. Keep
  the 11 CSS pixel split target and 5 CSS pixel scrollbar. Browser border
  rounding at fractional scales does not justify thinning every rule.

## Measured changes

The non-macOS Settings panel began beneath a single 34 CSS pixel header even
when an extra tab row covered its title and **Open config file** button. The
[original panel](evidence/hidpi-chrome/settings-before.png) overlapped the tab
strip by 34.04 CSS pixels at 175%. The
[corrected panel](evidence/hidpi-chrome/settings.png) reserves both rows when a
terminal is present. Both images use 100%. Only Settings moves, preserving the
[hidden terminal's size](adrs/adr-0010-settings-tab-hosting-and-persistence.md).
The navigation bar also clipped the
[profile menu](evidence/hidpi-chrome/menu.png). Clipping the tab list keeps
long titles contained while letting the menu extend below its sibling.

The packaged Settings test for #471 measures the heading and **Open config
file** button against the tab strip. It checks both centres and every device
pixel centre inside the button's rounded hit area. An independent box lets
Chromium apply its own corner rounding at fractional zoom. An overlay near one
corner must fail even when the centre works. The test also checks the terminal
and Settings tabs remain reachable. It checks the normal 1000 × 800 window at
default zoom, a 1000 × 800 window at page zoom 1.25, and a short 1000 × 360
window at the same zoom. It then restores the original zoom and viewport and
repeats the layout check. The test also preserves a selected terminal sentinel
and its scrollback across Settings visits and viewport changes, checks the
PTY-reported grid on return, and checks that grid again after restoring the
viewport. The fixture fills one screen before printing the sentinel. This keeps
disposable blank rows out of the selection when the viewport shrinks. It
compares all selected text exactly, including three spaces printed at the end
of the sentinel line.

A separate fullscreen and restore cycle checks the Settings layout after each
transition. Bare Xvfb can acknowledge fullscreen without resizing the window.
Its state flags do not qualify native fullscreen placement.

A Linux/Xvfb integration probe at 1280 × 800 and device pixel ratio 1 measured
the unchanged layout with the strip ending at 68.98 CSS pixels, the heading
starting at 53.80 and the button at 49.99. The corrected layout measured 69, 89
and 85 CSS pixels respectively. The button centre hit-tested successfully near
the right edge of the 1280-pixel viewport. The packaged regression and these
measurements cover the two-row Linux header only. The single-row header,
Windows and macOS, native fullscreen and OS-restored window states remain
untested.

On 28 December 2026, the Ibara WSL2 integration build combined #461 at
`1984e12a`, the renderer build and style changes from #449 at `0c578ca7` and
the changes for #457. Electron 45.2.1 used Chromium 156.0.8078.75 and software
rendering. Xvfb trials with forced scale used keyboard shortcuts. The three
title captures in each trial were identical. The table reports the pixels
changed by the blur control.

| Scale                                       | Logical window | Physical raster | Device pixel ratio | Changed pixels |
| ------------------------------------------- | -------------- | --------------- | ------------------ | -------------- |
| [100%](evidence/hidpi-chrome/title-100.png) | 900 × 600      | 900 × 600       | 1.2                | 1,851          |
| [125%](evidence/hidpi-chrome/title-125.png) | 900 × 600      | 1125 × 750      | 1.5                | 3,185          |
| [150%](evidence/hidpi-chrome/title-150.png) | 900 × 600      | 1350 × 900      | 1.8                | 4,202          |
| [175%](evidence/hidpi-chrome/title-175.png) | 901 × 600      | 1577 × 1050     | 2.1                | 6,578          |
| [200%](evidence/hidpi-chrome/title.png)     | 900 × 600      | 1800 × 1200     | 2.4                | 8,707          |
| [250%](evidence/hidpi-chrome/title-250.png) | 900 × 600      | 2250 × 1500     | 3.0                | 13,762         |

The default WSLg launch negotiated Wayland at 2× without a scale override. Its
[title](evidence/hidpi-chrome/title.png) matched the 2× Xvfb title exactly. The
[blurred title](evidence/hidpi-chrome/blurred-title.png)
differed by 8,707 pixels and the
[enlarged title](evidence/hidpi-chrome/enlarged-title.png) by 2,544. The split
shortcut timed out under WSLg with an unfocused application window. The
complete layout trial used RPC setup. Native host presentation, focused
shortcuts, mixed-display moves, native GPU rendering, Windows and macOS
controls still need qualification under #458. A custom light background also
showed low contrast with the inherited white title controls. The probe leaves
those colours unchanged.
