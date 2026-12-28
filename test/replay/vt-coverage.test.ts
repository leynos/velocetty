/** @file Guard the original VT replay fixture's intermediate state coverage. */
import {expect, test} from 'bun:test';
import {frames, verifyFrames} from './vt-frames';

test('the original fixture checks both double-height halves', () => {
  expect(frames.find(({name}) => name === 'double-height-top')).toMatchObject({
    bytes: '\x1B[2J\x1B[H\x1B#3TOP',
    rows: ['TOP']
  });
  expect(frames.find(({name}) => name === 'double-height-bottom')).toMatchObject({
    bytes: '\x1B[2;1H\x1B#4BOTTOM',
    rows: ['TOP', 'BOTTOM']
  });
});

test('replay verification catches a lost SGR attribute or colour', () => {
  const expected = frames.map(({name, rows, cells}) => (cells ? {name, rows, cells} : {name, rows}));
  const observation = structuredClone(expected);
  verifyFrames({'0': expected, '120': structuredClone(expected), '960': structuredClone(expected)});

  const styledFrame = observation.find(({name}) => name === 'attribute-combination');
  const styledCell = styledFrame?.cells?.[0];
  if (!styledCell) throw new Error('Expected the attribute-combination fixture cell');
  styledCell.underline = false;
  styledCell.foreground.color = 0x00_00_00;

  expect(() => verifyFrames({'0': expected, '120': observation, '960': expected})).toThrow();
});
