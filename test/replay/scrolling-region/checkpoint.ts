/**
 * @file Derive row geometry and compare captured state with the independent region oracle.
 * The runner supplies decoded pixels and snapshots, so tests can exercise failure paths without Electron.
 */
import {compareFrame, geometry, type ExpectedFrame, type TraceStep} from './oracle';

export type Snapshot = Readonly<{
  lines: readonly {text: string; cells: readonly (readonly (string | number)[])[]}[];
  cursor: readonly number[];
  scrollback: number;
}>;

/** Example: scrollback of one skips the first stored line when locating the styled row. */
export function observedFrame(
  state: Snapshot
): Pick<ExpectedFrame, 'rows' | 'cursor' | 'scrollback' | 'redBoldRow' | 'storedRows'> {
  const visible = state.lines.slice(state.scrollback, state.scrollback + geometry.rows);
  const [column, row] = state.cursor;
  const redBoldRow = visible.findIndex(
    (line) => line.text === '03' && line.cells[0]?.[2] === 1 && Boolean(line.cells[0]?.[4])
  );
  return {
    rows: visible.map((line) => line.text),
    cursor: [column, row],
    scrollback: state.scrollback,
    storedRows: state.lines.slice(0, state.scrollback).map((line) => line.text),
    redBoldRow: redBoldRow === -1 ? null : redBoldRow
  };
}

/** Example: row zero is reported as row one in a human-readable difference. */
export function changedGuards(guards: Record<number, string>, baseline: Record<number, string>): string[] {
  return Object.entries(guards)
    .filter(([row, hash]) => hash !== baseline[Number(row)])
    .map(([row]) => `guard row ${Number(row) + 1} changed in the picture`);
}

type TerminalComparison = Readonly<{
  actual: ReturnType<typeof observedFrame>;
  columns: number;
  rows: number;
  observedBytes: Buffer;
  delivered: Buffer;
}>;

type Comparison = Readonly<{
  step: TraceStep;
  terminal: TerminalComparison | null;
  guardBaseline: Record<number, string>;
  guards: Record<number, string> | null;
}>;

function terminalDifferences(step: TraceStep, {actual, columns, rows, observedBytes, delivered}: TerminalComparison) {
  const differences = compareFrame(step.expected, actual);
  if (columns !== geometry.columns || rows !== geometry.rows) {
    differences.push(`terminal geometry changed to ${columns}x${rows}`);
  }
  if (!observedBytes.equals(delivered)) differences.push('delivered bytes differ from the fixture prefix');
  return differences;
}

/** Example: a missing picture still permits a comparison of the terminal and delivered bytes. */
export function compareCheckpoint({step, terminal, guards, guardBaseline}: Comparison) {
  const differences = terminal ? terminalDifferences(step, terminal) : [];
  if (guards && !step.baseline) differences.push(...changedGuards(guards, guardBaseline));
  return differences;
}
