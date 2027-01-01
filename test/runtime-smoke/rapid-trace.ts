/**
 * @file Define a short PTY trace with many redraws in one synchronized block.
 * This workload is separate from the frozen synthetic-v1 retrospective trace.
 */
import {createHash} from 'node:crypto';

export const rapidRedrawCount = 32;
export const rapidFinalSentinel = 'RAPID-FINAL-6D2F84A1';

/** Example: rapidTrace() returns one deterministic PTY write ending at a known cursor. */
export function rapidTrace() {
  const redraws = Array.from(
    {length: rapidRedrawCount},
    (_, index) => `\u001B[HREDRAW-${String(index).padStart(2, '0')}`
  );
  const text = [
    '\u001B[?1049h',
    '\u001B[2J\u001B[H',
    '\u001B[?2026h',
    ...redraws,
    '\u001B[?2026l',
    `\u001B[2;1H${rapidFinalSentinel}`,
    '\u001B[4;7H'
  ].join('');
  const bytes = Buffer.from(text, 'ascii');
  return {
    bytes,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    redrawCount: rapidRedrawCount,
    finalLine: `REDRAW-${String(rapidRedrawCount - 1).padStart(2, '0')}`,
    finalSentinel: rapidFinalSentinel,
    cursor: [6, 3] as const
  };
}

export type RapidParserState = {
  lines: readonly {text: string}[];
  cursor: readonly number[];
  columns: number;
  rows: number;
  buffer: string;
  scrollback: number;
};

function verifyCursor(state: RapidParserState, trace: ReturnType<typeof rapidTrace>) {
  if (state.cursor[0] !== trace.cursor[0] || state.cursor[1] !== trace.cursor[1]) {
    throw new Error(`Unexpected rapid PTY cursor: ${JSON.stringify(state.cursor)}`);
  }
}

/** Example: requireRapidParserState(state) rejects a trace missing its last redraw or sentinel. */
export function requireRapidParserState(state: RapidParserState) {
  const trace = rapidTrace();
  const lines = state.lines.map(({text}) => text.trimEnd());
  if (state.buffer !== 'alternate') throw new Error(`Expected alternate screen, got ${state.buffer}`);
  if (lines[0] !== trace.finalLine) throw new Error(`Missing final redraw: ${lines[0] ?? '<empty>'}`);
  if (lines[1] !== rapidFinalSentinel) throw new Error('Missing rapid PTY final sentinel');
  verifyCursor(state, trace);
  return {
    lines,
    cursor: [...state.cursor],
    columns: state.columns,
    rows: state.rows,
    buffer: state.buffer,
    scrollback: state.scrollback
  };
}
