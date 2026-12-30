# Curated graphics workloads for baud-to-the-bone

These workloads supply repeatable visual inputs for #317 and #322. The Chafa
and Termflix traces are checked into this branch; their source builds, package
extracts and run logs stay in the expiring scratch evidence task. Keep the
original byte streams when comparing parser behaviour. A matching final screen
alone cannot establish correct intermediate presentation.

Run the commands below from this Velocetty worktree. Set `SCRATCH` to its
expiring `evidence/issue-354-graphics-demos` scratch task. Clone each source
there and check out the revision in the table before building. Keep build
output in this worktree's ignored `target/` directory.

## Pinned sources and licences

| Workload                                                                  | Revision or package                                                                                    | Licence                             | Material retained here               |
| ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ | ----------------------------------- | ------------------------------------ |
| [Notcurses](https://github.com/dankamongmen/notcurses)                    | `d08cd230ea087f7bcd0dd0c66c4c15fe49000d95`                                                             | Apache-2.0 per upstream `COPYRIGHT` | Packaged runner and summary checks   |
| [Termflix](https://github.com/paulrobello/termflix)                       | `5403264fd2afc811b68a53fc8f29321e67daeae2`                                                             | MIT                                 | Four compressed PTY traces           |
| [Manday](https://github.com/leynos/manday)                                | `4b3dadaee4d14fd202144ca722083d5d8fa75547`                                                             | ISC                                 | Interactive explorer only            |
| [Chafa](https://github.com/hpjansson/chafa)                               | Fedora 43 `chafa` and `chafa-libs` 1.18.3; source reference `6c19a0fa476cd49530dffe96814732d3e86a3047` | LGPL-3.0                            | Generated PNG images and ANSI traces |
| [TerminalTextEffects](https://github.com/ChrisBuilds/terminaltexteffects) | `61920597be4a55b2081787a0a23c8cb0155f729b`                                                             | MIT                                 | Sparse input and `.tterec` recording |
| [TachyonFX](https://github.com/ratatui/tachyonfx)                         | `67bfe90adf89e48952baec36e73bc00f27e49242`                                                             | MIT                                 | Compressed PTY trace and key timings |
| [vtebench](https://github.com/alacritty/vtebench)                         | `ead80032e57dee2e75f0b51f2ea67528647d9944`                                                             | MIT OR Apache-2.0                   | Measurement recipe only              |

All committed PNG and trace bytes were generated for this test from fixed
parameters or recorded from the pinned programs. No upstream executable or
source tree is redistributed here. A live workload requires its own pinned
source and build on the reference host. Keep package licence notices with
locally extracted RPMs.

## Offline Chafa zoom

`test/replay/graphics/generate-chafa.ts` computes four 120 × 54 Mandelbrot
images with a fixed centre, four spans and a 96-iteration limit. The images
were converted to PNG with ImageMagick `convert -strip PNG24:-`, then rendered
with Chafa 1.18.3 using `--format=symbols`, `--colors=256`, `--size=40x18`,
`--dither=none` and `--threads=1`. Each zoom has quad, sextant, Braille and
legacy symbol output. The manifest records PNG and ANSI SHA-256 digests. These
cells and colour choices are fixed; the four modes exercise different glyph
geometry over the same image.

The player validates all 16 trace digests before writing any bytes. It clears
the viewport before each frame, writes a per-frame sentinel on row 20 and a
final sentinel on row 21. Use at least 40 columns by 22 rows in a Bash PTY. The
short sequence is about 11.2 seconds; `--duration` loops it for a longer run.
`--period-ms=50` gives a bounded smoke. This replay needs no Chafa binary or
network access.

```bash
bun test/replay/graphics/play.ts chafa --period-ms=50
bun test/replay/graphics/play.ts chafa --duration=1800
```

The fixed fractal was generated here because the pinned Manday application
provides an interactive explorer without a headless image export. The generator
does not claim to reproduce a Manday viewport or its palette.

## Live and recorded alternatives

Build Notcurses with FFmpeg support. Keller needs image decoding and a minimal
build can exit successfully after skipping Keller. The reference build used
Fedora 43 FFmpeg 7.1.5, libunistring and ncurses development headers. Keep the
pinned data directory alongside the source. Set `APP` to the absolute path of
the unpacked Linux executable and `OUT` to a fresh directory in the expiring
evidence task.

```bash
cmake -S "$SCRATCH/notcurses" -B target/notcurses-ffmpeg \
  -DUSE_MULTIMEDIA=ffmpeg -DUSE_PANDOC=off -DUSE_DOCTEST=off \
  -DUSE_DEFLATE=off -DCMAKE_BUILD_TYPE=RelWithDebInfo
cmake --build target/notcurses-ffmpeg --target notcurses-demo
xvfb-run -a bun test/replay/graphics/notcurses.ts "$OUT" "$APP" \
  target/notcurses-ffmpeg "$SCRATCH/notcurses/data"
```

The harness checks a 100 × 45 Bash PTY and runs `notcurses-demo -k -c -d 0.1`
with the pinned data directory and the `kmug` selection. It saves the final
terminal text, screenshot and frame counts. The driver also samples 45 rows of
live terminal text at 500 ms intervals in `capture.json`. It keeps elapsed
times and skips consecutive duplicate screens. These samples show intermediate
output but cannot recover every frame or its colours. It rejects skipped,
aborted and failed demos, zero frames and reported render or raster failures. A
synthetic PTY without capability replies stalled, and a 75-column pane fell
below the 76-column minimum. Neither qualifies the selection.

The fixture `fixtures/notcurses-kmug.json` retains samples 0, 2 and 32
(zero-based) from the xterm.js 5.3 capture under Xvfb. These include the
initial prompt, an intermediate screen and the final report. The tests check
the recorded counts only for that run.

The sequence selects Keller, Mojibake, Uniblock and Grid in order. The seed
fixes random choices. Wall-clock scheduling can still change frame counts, so
the harness requires a positive count for each demo. The frame counts describe
Notcurses output and cannot establish how many frames the display presented.

Termflix 0.9.0 ran in a 40 × 20 PTY with `plasma`, seed 42, 10 fps and
`--single-threaded`. The four captures cross Braille and half-block with ANSI
256 and RGB (`true-color`). They contain two seconds of output; the compressed
files and manifest retain their reviewed raw hashes. Wall-clock frame pacing is
not deterministic, so compare these exact captured streams when doing
retrospective parser tests.

The Braille RGB and half-block ANSI 256 captures stop during a colour sequence
in frame 20. Keep both original streams intact. The comparison replays the
first 19 complete synchronized frames of all four captures. Each frame requires
a start marker, a final attribute reset and an end marker. A cleanup marker
alone cannot complete a partial frame. At frames 1, 10 and 19, compare the 40 ×
20 cell digest, first glyph class and foreground mode. All 12 checkpoints
distinguish the requested glyph and colour modes.

For a live run, use the pinned binary.

```bash
CARGO_TARGET_DIR="$PWD/target/termflix" \
  cargo build --locked --release --manifest-path "$SCRATCH/termflix/Cargo.toml"
"$PWD/target/termflix/release/termflix" plasma -r braille -c ansi256 \
  --seed 42 --fps 10 --single-threaded
```

TerminalTextEffects 0.15.0 generated the sparse highlight recording from
`fixtures/sparse-input.txt` with seed 42, 40 × 12 cells and 60 fps. The
versioned `.tterec` contains 129 frames. Replay it with the pinned source:

```bash
PYTHONPATH="$SCRATCH/terminaltexteffects" python3 -m terminaltexteffects \
  --play test/replay/graphics/fixtures/tte-highlight.tterec
```

Python is used here because the upstream program is a Python package. The fixed
final input line is `BAUD-SPARSE-FINAL`.

The TachyonFX 0.25.3 `effect-registry` example is the scripted interactive
`Ratatui` dashboard. Build the pinned checkout with its locked dependencies,
placing output in this worktree:

```bash
CARGO_TARGET_DIR="$PWD/target/external-tachyonfx" \
  cargo build --locked --release --manifest-path "$SCRATCH/tachyonfx/Cargo.toml" \
  -p effect-registry
"$PWD/target/external-tachyonfx/release/effect-registry"
```

Keys `1`, `2` and `3` trigger button effects, `c` clears the message, and `q`
or Escape exits. Mouse hover and click are separate inputs. Its effects use
elapsed wall time, so record the actual input schedule and PTY output when
comparing builds; the pinned binary alone does not fix frame timing. The
reviewed 80 × 24 capture in `fixtures/tachyonfx/` sent `1`, `2`, `3`, `c` and
`q` at about 0.5-second intervals. It exited cleanly and recorded 85,233 PTY
bytes with visible button labels. The compressed trace and schedule retain
hashes and actual input times for retrospective comparison.

## Evidence boundaries and budgets

Run `bun test --isolate test/unit/graphics/` to check the captured bytes,
screen comparisons and terminal sentinels. The Chafa test runs the executable
player and feeds its output with Linux PTY newline processing into a single 40
× 22 xterm 5.3 buffer. It reads the top-left 36 × 16 crop from that same
buffer. Both digests include text, cell width, foreground and background modes
and values, and inverse video. Each frame label and the final sentinel must
survive playback. The four-pane #355 run owns sustained presentation checks.

The Chafa images and traces occupy 60,720 bytes (59.3 KiB). Four compressed
Termflix traces occupy 145,028 bytes (141.6 KiB), representing 938,640 bytes of
raw PTY data. The TTE recording is 4,104 bytes and the compressed dashboard
trace is 2,046 bytes. The 16 Chafa frames contain 49,837 bytes of ANSI data.
Retain the original traces for retrospective comparison, but set an explicit
duration before a soak to bound output and disk use.

`vtebench` 0.3.1 was built from the pinned source with output in this
worktree's ignored `target/vtebench/`:

```bash
CARGO_TARGET_DIR="$PWD/target/vtebench" \
  cargo build --locked --release --manifest-path "$SCRATCH/vtebench/Cargo.toml"
```

Its own README states that it measures PTY read throughput only. Use it as a
separate load input; report input to presentation latency, frame pacing, parser
lag and recovery from the Electron instrumentation in #322. Do not interpret a
vtebench score as those metrics.

## Packaged Linux observations

With WebGL disabled under Xvfb, xterm.js 5.3, 5.5 and 6.0 each matched all 16
full-size Chafa cell digests at 40 × 22 and all 16 crops at 36 × 16. Each frame
retained its label, and the sequence ended with `BAUD-CHAFA-FINAL-16`. A
matching cell digest cannot establish pixel fidelity or input latency.

All three packaged builds completed `kmug` at 100 × 45 with no failed renders
or rasters. The following counts come from one run per build.

| xterm.js | Keller | Mojibake | Uniblock | Grid |
| -------- | ------ | -------- | -------- | ---- |
| 5.3      | 140    | 677      | 210      | 768  |
| 5.5      | 140    | 660      | 210      | 768  |
| 6.0      | 140    | 717      | 210      | 768  |

The 30-minute four-pane runs and wider target comparisons remain separate
evidence under #355 and #322. The short checks here do not qualify those
workloads.
