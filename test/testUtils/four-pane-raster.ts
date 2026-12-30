/** @file Share paired workload buffers and contrasting cell pixels across four-pane raster tests. */
import type {PaneCheckpointState} from '../replay/four-pane/presented';

export const beforePanes: PaneCheckpointState[] = [
  {uid: 'pane-0', generation: 1, lines: ['▘▗▖▘'], cols: 80, rows: 24, webgl: false, dom: true, canvas: false},
  {
    uid: 'pane-1',
    generation: 2,
    lines: ['notcurses-demo', '║22═══════3.83s═box═════║'],
    cols: 80,
    rows: 24,
    webgl: false,
    dom: true,
    canvas: false
  },
  {
    uid: 'pane-2',
    generation: 3,
    lines: ['BAUD-CHAFA-2-SEXTANT'],
    cols: 80,
    rows: 24,
    webgl: false,
    dom: true,
    canvas: false
  },
  {
    uid: 'pane-3',
    generation: 4,
    lines: ['EffectRegistry Demo', 'Status                 '],
    cols: 80,
    rows: 24,
    webgl: false,
    dom: true,
    canvas: false
  }
];

export const afterPanes: PaneCheckpointState[] = [
  {uid: 'pane-0', generation: 1, lines: ['▝▘▗▖'], cols: 80, rows: 24, webgl: false, dom: true, canvas: false},
  {
    uid: 'pane-1',
    generation: 2,
    lines: ['notcurses-demo', '║58══════10.37s═box═════║'],
    cols: 80,
    rows: 24,
    webgl: false,
    dom: true,
    canvas: false
  },
  {
    uid: 'pane-2',
    generation: 3,
    lines: ['BAUD-CHAFA-0-BRAILLE'],
    cols: 80,
    rows: 24,
    webgl: false,
    dom: true,
    canvas: false
  },
  {
    uid: 'pane-3',
    generation: 4,
    lines: ['EffectRegistry Demo', 'Status               ▉▊▋▌'],
    cols: 80,
    rows: 24,
    webgl: false,
    dom: true,
    canvas: false
  }
];

/** Example: pixels(true) supplies four foreground pixels in a 10 by 10 cell. */
export function pixels(ink: boolean) {
  const bytes = Buffer.alloc(10 * 10 * 4);
  if (ink) {
    for (let pixel = 0; pixel < 4; pixel++) bytes.fill(255, pixel * 4, pixel * 4 + 4);
  }
  return bytes.toString('base64');
}
