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

| Workload                                                                  | Revision or package                                                                                    | Licence                              | Material retained here               |
| ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ | ------------------------------------ | ------------------------------------ |
| [Notcurses](https://github.com/dankamongmen/notcurses)                    | `d08cd230ea087f7bcd0dd0c66c4c15fe49000d95`                                                             | Apache-2.0; see upstream `COPYRIGHT` | Commands and selection               |
| [Termflix](https://github.com/paulrobello/termflix)                       | `5403264fd2afc811b68a53fc8f29321e67daeae2`                                                             | MIT                                  | Four compressed PTY traces           |
| [Manday](https://github.com/leynos/manday)                                | `4b3dadaee4d14fd202144ca722083d5d8fa75547`                                                             | ISC                                  | No output; see limitation below      |
| [Chafa](https://github.com/hpjansson/chafa)                               | Fedora 43 `chafa` and `chafa-libs` 1.18.3; source reference `6c19a0fa476cd49530dffe96814732d3e86a3047` | LGPL-3.0                             | Generated PNG images and ANSI traces |
| [TerminalTextEffects](https://github.com/ChrisBuilds/terminaltexteffects) | `61920597be4a55b2081787a0a23c8cb0155f729b`                                                             | MIT                                  | Sparse input and `.tterec` recording |
| [TachyonFX](https://github.com/ratatui/tachyonfx)                         | `67bfe90adf89e48952baec36e73bc00f27e49242`                                                             | MIT                                  | Build and control recipe             |
| [vtebench](https://github.com/alacritty/vtebench)                         | `ead80032e57dee2e75f0b51f2ea67528647d9944`                                                             | MIT OR Apache-2.0                    | Measurement recipe only              |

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
final sentinel on row 21. Use at least 40 columns by 21 rows in a Bash PTY. The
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

Notcurses was built without multimedia support, using the pinned source, Fedora
43 `libunistring-devel` and `ncurses-devel` headers, and the host runtime
libraries. Its executable lives in this worktree's ignored `target/notcurses/`.
Run Keller, Mojibake, Uniblocks and Grid in that order:

```bash
export TERM=xterm-256color
export LD_LIBRARY_PATH="$PWD/target/notcurses"
"$PWD/target/notcurses/notcurses-demo" -k -c -d 0.1 -p "$SCRATCH/notcurses/data" kmug
```

`-c` fixes Notcurses' PRNG seed, `-d 0.1` bounds its animation delay, and `-p`
points at the pinned source's data directory. A pane must be at least 76 × 24
cells; use 100 × 45 for the reference selection. A synthetic PTY without
terminal capability replies stalled during startup. A 75-column packaged pane
rejected the demo before any rendering. Those runs are coverage gaps, not
passes. A later 111 × 30 packaged smoke showed visible Notcurses `box` demo
activity, proving the binary can render in this terminal. The requested
four-demo `kmug` selection still needs a separate check at that geometry.

Termflix 0.9.0 ran in a 40 × 20 PTY with `plasma`, seed 42, 10 fps and
`--single-threaded`. The four captures cross Braille and half-block with ANSI
256 and RGB (`true-color`). They contain two seconds of output; the compressed
files and manifest retain their reviewed raw hashes. Wall-clock frame pacing is
not deterministic, so compare these exact captured streams when doing
retrospective parser tests. For a live run, use the pinned binary:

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

Run `bun test --isolate test/replay/graphics/fixtures.test.ts` to verify the
committed image, ANSI, compressed PTY and TTE recording bytes. It also parses
each Chafa trace with the pinned xterm 5.3 parser at 40 × 22 cells and at a 36
× 16 intermediate crop. The snapshots retain cell content and colours for both
geometries; every full-size frame must retain its sentinel. Chafa replay checks
hashes at runtime. Capture stable cells, intermediate crops and final sentinels
again in each packaged terminal. The four-pane #355 run owns those presentation
checks and the 30-minute reference duration.

The Chafa source images and traces occupy about 116 KiB; four compressed
Termflix traces occupy about 148 KiB, representing 938 KiB of raw PTY bytes.
The TTE recording is 4 KiB and the dashboard trace compresses to about 8 KiB.
The Chafa short player emits about 50 KiB over 16 frames. Retain the original
traces for retrospective comparison, but set an explicit duration before a soak
to bound output and disk use.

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

Current gaps are the requested `kmug` Notcurses selection at sufficient pane
width, a 30-minute four-pane run and packaged target coverage. These belong to
issues #355 and #322; mark them missing until the referenced runs exist.
