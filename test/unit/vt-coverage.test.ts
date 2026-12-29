/**
 * @file Check the intermediate state required by the animation in vt-frames.ts.
 * Mutate captured rows, attributes and bell counts independently to ensure that
 * verifyFrames rejects a missing effect even when the final screen matches.
 */
import {expect, test} from 'bun:test';
import fc from 'fast-check';
import {fastCheckRunCount} from '../testUtils/fast-check-runs';
import {frames, verifyFrames} from '../replay/vt-frames';
import {setupHappyDom} from '../testUtils/happy-dom';
import type {Terminal} from 'xterm';

function reports() {
  const expected = frames.map(({bytes: _bytes, ...observation}) => observation);
  return structuredClone({'0': expected, '120': structuredClone(expected), '960': structuredClone(expected)});
}

for (const name of ['double-height-top', 'double-height-bottom']) {
  test(`verifyFrames rejects a lost ${name} row at 960 bytes per second`, () => {
    const observed = reports();
    verifyFrames(observed);
    const frame = observed['960'].find((item) => item.name === name);
    if (!frame) throw new Error('Missing double-height frame');
    frame.rows.pop();
    expect(() => verifyFrames(observed)).toThrow();
  });
}

test('verifyFrames rejects each changed blink or emphasis combination', () => {
  for (let column = 0; column < 16; column++) {
    const observed = reports();
    const frame = observed['120'].find((item) => item.name === 'blink-combinations');
    const cell = frame?.cells?.[column];
    if (!cell) throw new Error('Missing emphasis cell');
    cell.blink = !cell.blink;
    expect(() => verifyFrames(observed)).toThrow();
  }
});

test('replay verification catches a lost SGR attribute or colour', () => {
  const expected = frames.map(({bytes: _bytes, ...observation}) => observation);
  const observation = structuredClone(expected);
  verifyFrames({'0': expected, '120': structuredClone(expected), '960': structuredClone(expected)});

  const styledFrame = observation.find(({name}) => name === 'attribute-combination');
  const styledCell = styledFrame?.cells?.[0];
  if (!styledCell) throw new Error('Expected the attribute-combination fixture cell');
  styledCell.underline = false;
  styledCell.blink = true;
  styledCell.foreground.color = 0x00_00_00;

  expect(() => verifyFrames({'0': expected, '120': observation, '960': expected})).toThrow();
});

for (const rate of ['0', '120', '960'] as const) {
  for (const [name, incorrect] of [
    ['device-string-open', 'PRErEM1'],
    ['device-string-end', 'PRErEM1POST'],
    ['device-string-end', 'PRE']
  ] as const) {
    test(`verifyFrames rejects ${incorrect} at ${name} and rate ${rate}`, () => {
      const observed = reports();
      const frame = observed[rate].find((item) => item.name === name);
      if (!frame) throw new Error('Missing device string checkpoint');
      frame.rows[0] = incorrect;
      expect(() => verifyFrames(observed)).toThrow();
    });
  }
}

for (const rate of ['0', '120', '960'] as const) {
  test(`indicator commands do not print text or swallow bells at rate ${rate}`, () => {
    const observed = reports();
    const frame = observed[rate].find((item) => item.name === 'bell-and-indicators');
    if (!frame) throw new Error('Missing indicator checkpoint');
    verifyFrames(observed);
    Object.assign(frame, {bells: 2});
    expect(() => verifyFrames(observed)).toThrow();
    Object.assign(frame, {bells: 3, rows: ['LEFTqRIGHT']});
    expect(() => verifyFrames(observed)).toThrow();
  });
}

// Pin silent controls as well as output. In particular, omitting a standalone
// ST would otherwise leave exactly the same visible text in the parser.
const boundaryChecks = [
  {
    name: 'cursor-up-default',
    control: '\x1B[A',
    rows: ['', '', '   Y', '  X'],
    cursor: [4, 2],
    wrong: ['', '', '', '  XY']
  },
  {
    name: 'cursor-up-explicit',
    control: '\x1B[2A',
    rows: ['', '   Y', '', '  X'],
    cursor: [4, 1],
    wrong: ['', '', '   Y', '  X']
  },
  {
    name: 'erase-below-seed',
    control: 'KEEPold',
    rows: ['ABOVE', 'KEEPold', 'BELOW'],
    cursor: [5, 2],
    wrong: ['ABOVE', 'KEEPold']
  },
  {
    name: 'erase-below',
    control: '\x1B[J',
    rows: ['ABOVE', 'KEEP!'],
    cursor: [5, 1],
    wrong: ['ABOVE', 'KEEP!ld', 'BELOW']
  },
  {name: 'standalone-terminator', control: 'IN\x1B\\OUT', rows: ['INOUT'], cursor: [5, 0], wrong: [String.raw`IN\OUT`]},
  {name: 'device-string-zero', control: '\x1BPrEM0\x1B\\', rows: ['AB'], cursor: [2, 0], wrong: ['ArEM0B']}
];

test('the synthetic control probes follow the original sixteen checkpoints and exercise each required form', () => {
  expect(frames.slice(16).map((frame) => frame.name)).toEqual(boundaryChecks.map((check) => check.name));
  for (const [index, check] of boundaryChecks.entries()) {
    const frame = frames[16 + index];
    expect(frame.bytes).toContain(check.control);
    expect(frame.rows).toEqual(check.rows);
  }
});

for (const {name, wrong} of boundaryChecks) {
  test(`verifyFrames rejects an incorrect ${name} result at every pace`, () => {
    for (const rate of ['0', '120', '960'] as const) {
      const observed = reports();
      const frame = observed[rate].find((item) => item.name === name);
      if (!frame) throw new Error(`Missing checkpoint ${name}`);
      frame.rows = wrong;
      expect(() => verifyFrames(observed)).toThrow();
    }
  });
}

function parserState(term: Terminal) {
  const buffer = term.buffer.active;
  const rows = Array.from({length: term.rows}, (_, y) => buffer.getLine(buffer.baseY + y)?.translateToString(true));
  while (rows.at(-1) === '') rows.pop();
  return {rows, cursor: [buffer.cursorX, buffer.cursorY]};
}

const write = (term: Terminal, bytes: Uint8Array) => new Promise<void>((resolve) => term.write(bytes, resolve));

type CreateTerminal = () => Terminal;

async function withXterm(run: (create: CreateTerminal) => Promise<void>) {
  const cleanup = await setupHappyDom();
  const oldSelf = Object.getOwnPropertyDescriptor(globalThis, 'self');
  Object.defineProperty(globalThis, 'self', {configurable: true, value: globalThis});
  try {
    const {Terminal} = await import('xterm');
    await run(() => new Terminal({cols: 80, rows: 24, allowProposedApi: true}));
  } finally {
    if (oldSelf) Object.defineProperty(globalThis, 'self', oldSelf);
    else Reflect.deleteProperty(globalThis, 'self');
    cleanup();
  }
}

test('xterm parses every synthetic row and retains the expected cursor after each boundary probe', async () => {
  await withXterm(async (create) => {
    const term = create();
    try {
      for (const frame of frames) {
        await write(term, new TextEncoder().encode(frame.bytes));
        const {rows, cursor} = parserState(term);
        expect(rows).toEqual(frame.rows);
        const check = boundaryChecks.find((item) => item.name === frame.name);
        if (check) expect(cursor).toEqual(check.cursor);
      }
    } finally {
      term.dispose();
    }
  });
});

async function parseChunks(create: CreateTerminal, ...chunks: Uint8Array[]) {
  const term = create();
  try {
    for (const chunk of chunks) await write(term, chunk);
    return parserState(term);
  } finally {
    term.dispose();
  }
}

function frameBytes(name: string) {
  const frame = frames.find((item) => item.name === name);
  if (!frame) throw new Error(`Missing parser boundary frame ${name}`);
  return frame.bytes;
}

// The closing backslash in device-string-end needs the preceding DCS and ESC.
// Join the two fixtures so every offset, including that seam, is a legal split.
for (const [name, text, column] of [
  ['device-string-open', 'PRE', 3],
  ['device-string-end', 'PREPOST', 7],
  ['device-string-zero', 'AB', 2],
  ['standalone-terminator', 'INOUT', 5]
] as const) {
  test(`${name} preserves rows and cursor across arbitrary byte splits`, async () => {
    const prefix = name === 'device-string-end' ? frameBytes('device-string-open') : '';
    const bytes = new TextEncoder().encode(prefix + frameBytes(name));
    await withXterm(async (create) => {
      const expected = await parseChunks(create, bytes);
      expect(expected).toEqual({rows: [text], cursor: [column, 0]});
      const max = bytes.length - 1;
      await fc.assert(
        fc.asyncProperty(fc.integer({min: 1, max}), async (offset) => {
          const observed = await parseChunks(create, bytes.subarray(0, offset), bytes.subarray(offset));
          expect(observed).toEqual(expected);
        }),
        {
          seed: 419_353,
          numRuns: fastCheckRunCount(),
          examples: Array.from({length: max}, (_, i): [number] => [i + 1])
        }
      );
    });
  }, 60_000);
}
