/**
 * @file Verify the rapid PTY workload and its independent parser and image comparisons.
 * These focused cases keep the generated trace separate from the frozen baseline fixture.
 */
import {createHash} from 'node:crypto';
import fc from 'fast-check';
import {describe, expect, test} from 'bun:test';
import {compareRapidCaptures, rapidComparisonMatches, type RapidCapture} from '../runtime-smoke/rapid-observation';
import {
  rapidFinalSentinel,
  requireRapidParserState,
  rapidRedrawCount,
  rapidTrace,
  type RapidParserState
} from '../runtime-smoke/rapid-trace';
import manifest from '../replay/fixtures/synthetic-v1/manifest.json';
import {fastCheckRunCount} from '../testUtils/fast-check-runs';

const parserState = (overrides: Partial<RapidParserState> = {}) => ({
  buffer: 'alternate',
  columns: 57,
  rows: 16,
  scrollback: 0,
  cursor: [6, 3],
  lines: [{text: 'REDRAW-31'}, {text: rapidFinalSentinel}],
  ...overrides
});

const finalRedraw = rapidTrace().finalLine;
const rapidLineArbitrary = fc.record({text: fc.string({maxLength: 40})});
const rapidCursorValueArbitrary = fc.integer({min: -10, max: 10});
const rapidStateArbitrary: fc.Arbitrary<RapidParserState> = fc.oneof(
  fc.constant(parserState()),
  fc.record({
    lines: fc.array(rapidLineArbitrary, {maxLength: 4}),
    cursor: fc.array(rapidCursorValueArbitrary, {maxLength: 4}),
    columns: fc.integer({min: -10, max: 100}),
    rows: fc.integer({min: -10, max: 100}),
    buffer: fc.string({maxLength: 24}),
    scrollback: fc.integer({min: -10, max: 100})
  })
);

const rapidCaptureArbitrary: fc.Arbitrary<RapidCapture> = fc.record({
  state: rapidStateArbitrary,
  image: fc.uint8Array({maxLength: 64}).map((bytes) => Buffer.from(bytes))
});

type ParserOutcome =
  | {accepted: true; value: ReturnType<typeof requireRapidParserState>}
  | {accepted: false; error: string};

function expectedParserOutcome(state: RapidParserState): ParserOutcome {
  const lines = state.lines.map(({text}) => text.trimEnd());
  if (state.buffer !== 'alternate') return {accepted: false, error: `Expected alternate screen, got ${state.buffer}`};
  if (lines[0] !== finalRedraw) return {accepted: false, error: `Missing final redraw: ${lines[0] ?? '<empty>'}`};
  if (lines[1] !== rapidFinalSentinel) return {accepted: false, error: 'Missing rapid PTY final sentinel'};
  if (state.cursor[0] !== 6 || state.cursor[1] !== 3) {
    return {accepted: false, error: `Unexpected rapid PTY cursor: ${JSON.stringify(state.cursor)}`};
  }
  return {
    accepted: true,
    value: {
      lines,
      cursor: [...state.cursor],
      columns: state.columns,
      rows: state.rows,
      buffer: state.buffer,
      scrollback: state.scrollback
    }
  };
}

function observeParserState(state: RapidParserState): ParserOutcome {
  try {
    return {accepted: true, value: requireRapidParserState(state)};
  } catch (error) {
    return {accepted: false, error: error instanceof Error ? error.message : String(error)};
  }
}

type ComparisonFlags = Readonly<{
  parserTextMatch: boolean;
  cursorMatch: boolean;
  gridMatch: boolean;
  bufferMatch: boolean;
  cellStateMatch: boolean;
  imageMatch: boolean;
}>;

const allComparisonFlags: ComparisonFlags = {
  parserTextMatch: true,
  cursorMatch: true,
  gridMatch: true,
  bufferMatch: true,
  cellStateMatch: true,
  imageMatch: true
};

const comparisonFlags = (capture: ReturnType<typeof compareRapidCaptures>): ComparisonFlags => ({
  parserTextMatch: capture.parserTextMatch,
  cursorMatch: capture.cursorMatch,
  gridMatch: capture.gridMatch,
  bufferMatch: capture.bufferMatch,
  cellStateMatch: capture.cellStateMatch,
  imageMatch: capture.imageMatch
});

type RapidPerturbation = 'parser-text' | 'cursor' | 'columns' | 'rows' | 'buffer' | 'cell-state' | 'image';

function perturbCapture(reference: RapidCapture, perturbation: RapidPerturbation): RapidCapture {
  const state = {
    ...reference.state,
    lines: reference.state.lines.map(({text}) => ({text})),
    cursor: [...reference.state.cursor]
  };
  let image = Buffer.from(reference.image);

  switch (perturbation) {
    case 'parser-text': {
      const combinedText = state.lines.map(({text}) => text).join('');
      state.lines = [{text: `${combinedText}!`}];
      break;
    }
    case 'cursor': {
      state.cursor[0] = (state.cursor[0] ?? 0) + 1;
      break;
    }
    case 'columns': {
      state.columns += 1;
      break;
    }
    case 'rows': {
      state.rows += 1;
      break;
    }
    case 'buffer': {
      state.buffer = `${state.buffer}!`;
      break;
    }
    case 'cell-state': {
      state.scrollback += 1;
      break;
    }
    case 'image': {
      image = Buffer.concat([image, Buffer.from([0])]);
      break;
    }
  }

  return {state, image};
}

// The cells fingerprint hashes lines, cursor, grid, buffer and scrollback.
// Therefore its match flag overlaps the four separately reported state fields;
// scrollback is the sole perturbation that changes only cellStateMatch.
const expectedFlagsByPerturbation: Record<RapidPerturbation, ComparisonFlags> = {
  'parser-text': {...allComparisonFlags, parserTextMatch: false, cellStateMatch: false},
  cursor: {...allComparisonFlags, cursorMatch: false, cellStateMatch: false},
  columns: {...allComparisonFlags, gridMatch: false, cellStateMatch: false},
  rows: {...allComparisonFlags, gridMatch: false, cellStateMatch: false},
  buffer: {...allComparisonFlags, bufferMatch: false, cellStateMatch: false},
  'cell-state': {...allComparisonFlags, cellStateMatch: false},
  image: {...allComparisonFlags, imageMatch: false}
};

const propertyOptions = {numRuns: fastCheckRunCount(), seed: 406_318};

describe('rapid PTY trace', () => {
  test('keeps a deterministic 32 redraw sequence inside one synchronized update', () => {
    const first = rapidTrace();
    const second = rapidTrace();
    const text = first.bytes.toString('ascii');
    expect(first.bytes).toEqual(second.bytes);
    expect(first.bytes).toHaveLength(447);
    expect(first.sha256).toBe(second.sha256);
    const expectedDigest = createHash('sha256').update(first.bytes).digest('hex');
    expect(first.sha256).toBe(expectedDigest);
    expect(first.sha256).not.toBe(manifest.rawBytes.sha256);
    expect(first.redrawCount).toBe(rapidRedrawCount);
    expect(text.match(/REDRAW-/g)).toHaveLength(rapidRedrawCount);
    expect([...(text.match(/REDRAW-\d\d/g) ?? [])]).toEqual(
      Array.from({length: rapidRedrawCount}, (_, index) => `REDRAW-${String(index).padStart(2, '0')}`)
    );
    expect(text.indexOf('\u001B[?2026h')).toBeLessThan(text.indexOf('REDRAW-00'));
    expect(text.lastIndexOf('\u001B[?2026l')).toBeGreaterThan(text.lastIndexOf('REDRAW-31'));
    expect(text).toContain(rapidFinalSentinel);
  });

  test('requires the final parser text, alternate buffer and cursor', () => {
    expect(requireRapidParserState(parserState())).toMatchObject({
      buffer: 'alternate',
      cursor: [6, 3],
      lines: ['REDRAW-31', rapidFinalSentinel]
    });
    expect(() => requireRapidParserState(parserState({cursor: [5, 3]}))).toThrow('Unexpected rapid PTY cursor');
    expect(() => requireRapidParserState(parserState({buffer: 'normal'}))).toThrow('Expected alternate screen');
    expect(() =>
      requireRapidParserState(parserState({lines: [{text: 'REDRAW-30'}, {text: rapidFinalSentinel}]}))
    ).toThrow('Missing final redraw');
    expect(() => requireRapidParserState(parserState({lines: [{text: 'REDRAW-31'}, {text: 'WRONG'}]}))).toThrow(
      'Missing rapid PTY final sentinel'
    );
  });

  test('requireRapidParserState accepts only valid states and returns the matching failure for every other state', () => {
    fc.assert(
      fc.property(rapidStateArbitrary, (state) => {
        expect(observeParserState(state)).toEqual(expectedParserOutcome(state));
      }),
      propertyOptions
    );
  });

  test('compares each generated capture dimension independently', () => {
    const perturbations = fc.constantFrom<RapidPerturbation>(
      'parser-text',
      'cursor',
      'columns',
      'rows',
      'buffer',
      'cell-state',
      'image'
    );
    fc.assert(
      fc.property(rapidCaptureArbitrary, perturbations, (reference, perturbation) => {
        const observed = perturbCapture(reference, perturbation);
        expect(comparisonFlags(compareRapidCaptures(reference, observed))).toEqual(
          expectedFlagsByPerturbation[perturbation]
        );
      }),
      propertyOptions
    );
  });

  test('identical generated captures match every comparison dimension', () => {
    fc.assert(
      fc.property(rapidCaptureArbitrary, (reference) => {
        const observed: RapidCapture = {
          state: {
            ...reference.state,
            lines: reference.state.lines.map(({text}) => ({text})),
            cursor: [...reference.state.cursor]
          },
          image: Buffer.from(reference.image)
        };
        expect(comparisonFlags(compareRapidCaptures(reference, observed))).toEqual(allComparisonFlags);
      }),
      propertyOptions
    );
  });

  test('reports parser and presented-image mismatches independently in examples', () => {
    const reference = {state: parserState(), image: Buffer.from('same-frame')};
    const examples: ReadonlyArray<{name: string; observed: RapidCapture; expected: ComparisonFlags}> = [
      {
        name: 'identical capture',
        observed: {state: parserState(), image: Buffer.from('same-frame')},
        expected: allComparisonFlags
      },
      {
        name: 'stale image',
        observed: {state: parserState(), image: Buffer.from('stale-frame')},
        expected: {...allComparisonFlags, imageMatch: false}
      },
      {
        name: 'wrong cursor',
        observed: {state: parserState({cursor: [7, 3]}), image: Buffer.from('same-frame')},
        expected: {...allComparisonFlags, cursorMatch: false, cellStateMatch: false}
      },
      {
        name: 'changed parser text',
        observed: {
          state: parserState({lines: [{text: 'REDRAW-30'}, {text: rapidFinalSentinel}]}),
          image: Buffer.from('same-frame')
        },
        expected: {...allComparisonFlags, parserTextMatch: false, cellStateMatch: false}
      },
      {
        name: 'changed only a later parser line',
        observed: {
          state: parserState({lines: [{text: 'REDRAW-31'}, {text: `${rapidFinalSentinel}!`}]}),
          image: Buffer.from('same-frame')
        },
        expected: {...allComparisonFlags, parserTextMatch: false, cellStateMatch: false}
      },
      {
        name: 'changed columns',
        observed: {state: parserState({columns: 58}), image: Buffer.from('same-frame')},
        expected: {...allComparisonFlags, gridMatch: false, cellStateMatch: false}
      },
      {
        name: 'changed rows',
        observed: {state: parserState({rows: 17}), image: Buffer.from('same-frame')},
        expected: {...allComparisonFlags, gridMatch: false, cellStateMatch: false}
      },
      {
        name: 'changed buffer',
        observed: {state: parserState({buffer: 'normal'}), image: Buffer.from('same-frame')},
        expected: {...allComparisonFlags, bufferMatch: false, cellStateMatch: false}
      },
      {
        name: 'changed scrollback cell state',
        observed: {state: parserState({scrollback: 1}), image: Buffer.from('same-frame')},
        expected: {...allComparisonFlags, cellStateMatch: false}
      }
    ];

    for (const example of examples) {
      const comparison = compareRapidCaptures(reference, example.observed);
      expect(comparisonFlags(comparison)).toEqual(example.expected);
      expect(rapidComparisonMatches(comparison)).toBe(Object.values(example.expected).every(Boolean));
    }

    const laterLine = examples.find(({name}) => name === 'changed only a later parser line');
    if (!laterLine) throw new Error('Missing later-line regression example');
    expect(laterLine.observed.state.lines[0]?.text).toBe(reference.state.lines[0]?.text);
    expect(laterLine.observed.state.lines[1]?.text).not.toBe(reference.state.lines[1]?.text);
  });
});
