/**
 * @file Supply deterministic atlas pressure to atlas.ts and glyphs.test.ts.
 * stationary anchors the first row while glyphCycle and atlasSweep replay glyphPage
 * below it. verifyGlyphs checks expectedGlyphs separately from verifyReturn's pixels.
 */
import assert from 'node:assert/strict';
import {isDeepStrictEqual} from 'node:util';

const quadrants = [...'▖▗▘▙▚▛▜▝▞▟'];
const cjk = [...'界漢字日本語中文天地東西南北山水'];
const emoji = [...'🌐🍎🚀🐈🔥🎨🎵🏠🏆🌸🍋🚲🐟🌍💡🍇'];
const accents = [...'aeiouycnAEIOUYCN'];

function symbols(row: number) {
  const blocks = Array.from({length: 4}, (_, x) => quadrants[(row + x) % quadrants.length]);
  const lines = Array.from({length: 3}, (_, x) => String.fromCodePoint(9472 + row * 3 + x));
  return [...blocks, ...lines, accents[row], '\u0301', cjk[row], emoji[row]].join('');
}
export const stationary = 'KEEP ▀ 界 é 🌐';
const reference = `\x1B[?25l\x1B[2J\x1B[H${stationary}`;
const pressurePages = 32;

/** Example: reject missing emoji coverage even if identical tofu survives all cycles. */
export function verifyFontSample(
  fonts: readonly {postScriptName: string; glyphCount: number}[],
  mono = 'DejaVuSansMono'
) {
  const counts = fonts.map(({postScriptName, glyphCount}) => [postScriptName, glyphCount]);
  assert.deepEqual(
    Object.fromEntries(counts),
    {
      [mono]: 141,
      DejaVuSans: 512,
      DroidSansFallback: 17,
      NotoColorEmoji: 17
    },
    'Unexpected full-workload font coverage'
  );
}

function glyphRow(row: number) {
  const braille = Array.from({length: 32}, (_, i) => String.fromCodePoint(10_240 + ((row * 32 + i) % 256))).join('');
  return braille + symbols(row);
}

export const fontSample = `${stationary + Array.from({length: 16}, (_, row) => glyphRow(row)).join('')}END`;

/** Example: glyphPage(0) starts below the stationary first row. */
export function glyphPage(page: number) {
  const rows = Array.from({length: 16}, (_, row) => {
    const colour = page <= pressurePages ? `5;${16 + ((page * 16 + row) % 216)}` : `2;${page};${row * 15};180`;
    const style = (page + row) % 2 ? 1 : 3;
    return `\x1B[${row + 2};1H\x1B[2K\x1B[${style};38;${colour}m${glyphRow(row)}\x1B[0m`;
  });
  return `${rows.join('')}\x1B[18;1HEND`;
}

const narrow = (length: number) => Array.from({length}, () => 1);
const wide = [2, 0];
const rowWidths = [...narrow(40), ...wide, ...wide];
export const expectedGlyphs = {
  cursor: [3, 17],
  lines: [stationary, ...Array.from({length: 16}, (_, i) => glyphRow(i)), 'END'],
  widths: [[...narrow(7), ...wide, ...narrow(3), ...wide], ...Array.from({length: 16}, () => rowWidths), narrow(3)]
};

/** Example: verifyGlyphs(initial) rejects even a repeatable Unicode width error. */
export function verifyGlyphs({cursor, lines, widths}: typeof expectedGlyphs) {
  if (!isDeepStrictEqual(cursor, expectedGlyphs.cursor)) throw new Error('Incorrect sentinel position');
  if (!isDeepStrictEqual(lines, expectedGlyphs.lines)) throw new Error('Changed glyph text');
  if (!isDeepStrictEqual(widths, expectedGlyphs.widths)) throw new Error('Changed cell widths');
}

/** Example: verifyReturn(initial, current) checks the renderer independently of the terminal buffer. */
export function verifyReturn(referenceHash: string, observedHash: string) {
  if (referenceHash !== observedHash) throw new Error('Returning page differs');
}

/** Example: glyphCycle().trace replays the initial frame, 32 pressure pages and one return. */
export function glyphCycle() {
  const pressure = Array.from({length: pressurePages}, (_, i) => glyphPage(i + 1));
  const start = reference + glyphPage(0);
  return {start, pressure, trace: Buffer.from(start + pressure.join('') + glyphPage(0))};
}

/** Example: one extra sweep before the first natural return pressures multi-page caches. */
export function atlasSweep() {
  return Array.from({length: 96}, (_, index) => glyphPage(pressurePages + 1 + index));
}

type AtlasTurnoverEvents = Readonly<{
  changed: number;
  removed: number;
  tracksRemoval: boolean;
  observable: boolean;
}>;
export type NaturalTurnoverEvidence = 'removal-event' | 'atlas-change-only';

function verifyEventCapabilities(initial: AtlasTurnoverEvents, current: AtlasTurnoverEvents) {
  if (initial.tracksRemoval !== current.tracksRemoval) throw new Error('Atlas removal tracking changed');
  if (initial.observable !== current.observable) throw new Error('Atlas event observability changed');
  if (!initial.observable) throw new Error('Atlas change events are unavailable');
}

function verifyRemovalCount(initial: AtlasTurnoverEvents, current: AtlasTurnoverEvents): NaturalTurnoverEvidence {
  if (!(current.removed > initial.removed)) throw new Error('No natural atlas removal observed after the reference');
  return 'removal-event';
}

function verifyChangeCount(initial: AtlasTurnoverEvents, current: AtlasTurnoverEvents): NaturalTurnoverEvidence {
  if (!(current.changed > initial.changed)) throw new Error('No natural atlas change observed after the reference');
  return 'atlas-change-only';
}

/** Example: older WebGL APIs can use atlas changes when they have no removal event. */
export function verifyNaturalTurnover(
  initial: AtlasTurnoverEvents,
  current: AtlasTurnoverEvents
): NaturalTurnoverEvidence {
  verifyEventCapabilities(initial, current);
  return initial.tracksRemoval ? verifyRemovalCount(initial, current) : verifyChangeCount(initial, current);
}
