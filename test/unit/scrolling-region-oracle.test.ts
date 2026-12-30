/** @file Verify the independent scrolling-region row model and negative control. */
import {describe, expect, test} from 'bun:test';
import {
  buildScrollingRegionTrace,
  compareFrame,
  geometry,
  stressChunks,
  stressCycles,
  traceDigest
} from '../replay/scrolling-region/oracle';

const steps = buildScrollingRegionTrace();
const frame = (id: string) => {
  const step = steps.find((item) => item.id === id);
  if (!step) throw new Error(`Missing checkpoint ${id}`);
  return step.expected;
};

describe('scrolling-region oracle', () => {
  test('pins the short input and independently worked boundary rows', () => {
    expect(geometry).toEqual({columns: 12, rows: 8});
    expect(traceDigest(steps)).toBe('335bc3ca0272e37010bd351d6289e2bd51fca95d4510d39a86f6b7460787312f');
    expect(frame('outer-ind').rows).toEqual(['TOP', '03', '04', '05', '06', '07', '', 'BOT']);
    expect(frame('outer-ri').rows).toEqual(['TOP', '', '03', '04', '05', '06', '07', 'BOT']);
    expect(frame('outer-il').rows).toEqual(['TOP', '', '03', '', '04', '05', '06', 'BOT']);
    expect(frame('outer-dl').rows).toEqual(['TOP', '', '03', '', '05', '06', '', 'BOT']);
    expect(frame('inner-ind').rows).toEqual(['TOP', 'OUT2', 'IN4', 'IN5', '', 'OUT6', 'OUT7', 'BOT']);
    expect(frame('inner-ri').rows).toEqual(['TOP', 'OUT2', '', 'IN4', 'IN5', 'OUT6', 'OUT7', 'BOT']);
    expect(frame('next-full-screen-scroll').rows).toEqual(['OUT2', 'ascii', 'IN4', 'IN5', 'OUT6', 'OUT7', 'BOT', '']);
    expect(frame('next-full-screen-scroll').scrollback).toBe(1);
  });

  test('each cycle splits within a control sequence and preserves the input stream', () => {
    const input = Buffer.concat(steps.map((step) => Buffer.from(step.bytes)));
    for (let cycle = 0; cycle < stressCycles; cycle++) {
      const partitions = steps.map((step) => stressChunks(step.bytes, cycle));
      const chunks = partitions.flat();
      // A prefix ending just after ESC also splits the following CSI or designator.
      const splitInside = partitions.some((parts, index) => {
        const inputBytes = steps[index].bytes;
        const prefixes = parts.slice(0, -1);
        return (
          prefixes.length > 0 &&
          prefixes.every((part) => {
            const prefix = inputBytes.slice(0, part.byteOffset + part.byteLength);
            const escapeIndex = prefix.lastIndexOf(27);
            const suffix = Buffer.from(prefix.slice(escapeIndex + 1)).toString();
            return (
              escapeIndex !== -1 && [91, 40].includes(inputBytes[escapeIndex + 1]) && /^(?:\[[0-?]*|\()?$/.test(suffix)
            );
          })
        );
      });
      expect(splitInside).toBe(true);
      expect(Buffer.concat(chunks.map((chunk) => Buffer.from(chunk)))).toEqual(input);
    }
    expect(stressChunks(steps[0].bytes, 0)[0]).toEqual(new Uint8Array([27]));
  });

  test('a deliberately stale guard row fails the semantic assertion', () => {
    const expected = frame('inner-ind');
    const stale = {...expected, rows: expected.rows.map((row, index) => (index === 6 ? 'STALE' : row))};
    expect(compareFrame(expected, stale)).toEqual(['row 7: OUT7 != STALE']);
    expect(compareFrame(expected, expected)).toEqual([]);
  });
});

test('the stored TOP guard must survive even with correct visible rows and scrollback count', () => {
  const expected = frame('next-full-screen-scroll');
  expect(expected.storedRows).toEqual(['TOP']);
  for (const storedRows of [[], ['CORRUPT']]) {
    expect(compareFrame(expected, {...expected, storedRows})).toContain('stored scrollback rows differ');
  }
});

test('every checkpoint pins the cursor and the protected rows independently of the input digest', () => {
  const outer = [0, 7];
  const inner = [0, 1, 5, 6, 7];
  expect(steps.map(({id, expected}) => [id, expected.cursor, expected.guardRows])).toEqual([
    ['outer-setup', [0, 1], outer],
    ['outer-ind', [0, 6], outer],
    ['outer-ri', [0, 1], outer],
    ['outer-il', [0, 3], outer],
    ['outer-dl', [0, 4], outer],
    ['outer-scroll-up', [0, 4], outer],
    ['outer-scroll-down', [0, 4], outer],
    ['inner-setup', [0, 2], inner],
    ['inner-ind', [0, 4], inner],
    ['inner-ri', [0, 2], inner],
    ['dec-graphics', [4, 2], inner],
    ['restore-full-screen', [0, 0], outer],
    ['next-full-screen-scroll', [0, 7], []]
  ]);
});

test('frame diagnostics identify isolated cursor, scrollback and attribute discrepancies', () => {
  const expected = frame('outer-ind');
  expect(compareFrame(expected, expected)).toEqual([]);
  expect(compareFrame(expected, {...expected, cursor: [3, 6]})).toEqual(['cursor: 0,6 != 3,6']);
  expect(compareFrame(expected, {...expected, cursor: [0, 4]})).toEqual(['cursor: 0,6 != 0,4']);
  expect(compareFrame(expected, {...expected, scrollback: 1})).toEqual(['scrollback: 0 != 1']);
  expect(compareFrame(expected, {...expected, redBoldRow: null})).toEqual(['red bold row: 1 != null']);
});
