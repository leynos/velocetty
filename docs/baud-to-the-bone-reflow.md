# Mixed-width reflow replay

Issue #348 adds a deterministic Electron replay for terminal reflow across
width changes. The trace contains CJK wide cells, a combining mark, a wide
character at the right margin, and explicit paragraphs. It checks the normal
and alternate buffers, cursor, selection, scrollback, cell widths, and the
actual PTY dimensions after a pane splitter drag. The shell emits no output
during the replay; unexpected writes fail the checkpoint.

Run
`bun test/replay/reflow.ts <evidence-dir> <entry> <electron> <backend>
<xterm-version>`
from an Xvfb display. Add `--stress` to repeat ten resize cycles with pinned
chunk boundaries inside escape and UTF-8 sequences. The report records the
fixture digest, renderer backend, every checkpoint, and screenshots for the
short run. The runner independently checks that chunking reconstructs the exact
fixture bytes.

Add `--no-sentinel-control` instead of `--stress` to run the deliberately
failing baseline trace. It records the original and narrowed logical lines,
screenshots, and a separate input digest. The control succeeds only when it
reproduces the known `TAIL123456789` to `TAIL123459` loss; if the result
changes, review the migration comparison before drawing a conclusion.

The final no-sentinel control reproduced that exact loss on 5.3 Canvas, 5.5
Canvas and committed 6.0 DOM under the same GPU-off launch mode. These control
reports retain the before and after logical lines and screenshots in the
expiring evidence task.

The fixture ends with an explicit `SENTINEL` paragraph. Exploratory runs on
xterm 5.3, 5.5, and 6.0 also tested a deliberately omitted sentinel. In that
control, narrowing a 12-column active wrapped final line to nine columns lost
`678` from `TAIL123456789` on all three versions. This is a pre-existing reflow
gap, so the sentinel makes the migration comparison distinguish that known
behaviour from a regression in the surrounding paragraphs. Keep the no-sentinel
control when reviewing a future reflow change.

## Pinned Linux comparison

The final runner passed ten short checkpoints and 91 stress checkpoints on each
of xterm 5.3 Canvas, scoped 5.5 Canvas, and committed 6.0 DOM. Every run
reported the requested backend. The normal buffer preserved all five logical
paragraphs, the alternate buffer kept its physical rows, and each checkpoint
matched cursor, selection, scrollback, wide-cell continuation, write count and
PTY size expectations. The splitter drag changed the original PTY height on all
three builds. Its width also changed on 5.3 and 5.5 but remained 12 columns on
6.0; the oracle requires the observed height change, not a specific width
outcome.

Earlier exploratory WebGL runs also preserved the sentinel-backed text on 5.3,
5.5 and 6.0, and the no-sentinel gap appeared on all three. Current
`--use-angle=swiftshader` launches stalled before mount on this host. The final
Canvas and DOM controls used `ELECTRON_IS_DEV=0`, `LIBGL_ALWAYS_SOFTWARE=1`, and
`BAUD_DISABLE_GPU=1`, which selects X11 and `--disable-gpu`. These prove the
parser and fallback renderers under that launch mode. They do not qualify
hardware acceleration or physical drag hit testing.

The Xvfb divider has a zero-height hit target. The replay dispatches the
divider's actual mouse handlers using the parent pane geometry, then verifies
that the original PTY receives a changed size. This exercises the production
splitter handler, although it does not prove physical pointer hit testing.
