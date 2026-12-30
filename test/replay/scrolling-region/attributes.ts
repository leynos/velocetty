/** @file Check every visible cell against the oracle's expected palette and style. */
import type {Snapshot} from './checkpoint';
import {geometry, type ExpectedFrame} from './oracle';

// xterm's probe returns bit masks for styles. The 16-colour palette mode is
// distinct from an RGB colour or a 256-colour index with the same value.
const palette16 = 1 << 24;
const attributes = (redBold: boolean) => [
  redBold ? 1 : -1,
  -1,
  Number(redBold),
  0,
  0,
  0,
  redBold ? palette16 : 0,
  0,
  0,
  0,
  0,
  0,
  0
];

function matchesAttributes(actual: readonly (number | string)[], wanted: readonly number[]) {
  return (
    actual.length === wanted.length &&
    wanted.every((value, i) => value === (i === 2 ? Number(Boolean(actual[i])) : actual[i]))
  );
}

/** Example: a plain second digit in the red bold pair fails independently of the first. */
export function attributeDifferences(state: Snapshot, expected: ExpectedFrame) {
  const differences: string[] = [];
  for (let row = 0; row < geometry.rows; row++) {
    const cells = state.lines.at(state.scrollback + row)?.cells;
    for (let column = 0; column < geometry.columns; column++) {
      const actual = cells?.at(column)?.slice(2) ?? [];
      const wanted = attributes(row === expected.redBoldRow && column < 2);
      if (!matchesAttributes(actual, wanted))
        differences.push(`attributes at row ${row + 1}, column ${column + 1}: expected ${wanted}, observed ${actual}`);
    }
  }
  return differences;
}
