/**
 * @file Guard the filmstrip classifier, parser contract and active renderer query.
 * The tests exercise pure decisions from filmstrip.ts and the read-only page
 * query in filmstrip-queries.ts without launching Electron.
 */
import {expect, test} from 'bun:test';
import {
  classify,
  filmstripWrites,
  matchesFinal,
  expectedCheckpoints,
  requireCheckpointText,
  requireRendererMatch,
  requiresStrictComparison,
  verifyPair
} from '../replay/filmstrip';
import {detectRenderer} from '../replay/filmstrip-queries';
import {pollForStableFinal} from '../replay/filmstrip-capture';
import {setupHappyDom} from '../testUtils/happy-dom';
import type {Page} from 'playwright';
import {z} from 'zod';

const strip = (hashes: string) =>
  [...hashes].map((hash, i) => ({
    hash,
    captureStartedAtMs: i * 100,
    captureCompletedAtMs: i * 100 + 10,
    deadlineAtMs: 1000,
    finalFrameObserved: i === hashes.length - 1
  }));

test('polls until two matching final captures finish before the deadline', async () => {
  const frames = [
    {hash: 'A', text: 'READY ', captureStartedAtMs: 100, captureCompletedAtMs: 120},
    {hash: 'B', text: 'READY é B', captureStartedAtMs: 200, captureCompletedAtMs: 220},
    {hash: 'B', text: 'READY é B', captureStartedAtMs: 300, captureCompletedAtMs: 320}
  ];
  let calls = 0;
  const result = await pollForStableFinal(
    async () => {
      if (calls >= frames.length) throw new Error('Unexpected extra capture');
      const frame = frames[calls];
      calls += 1;
      return frame;
    },
    ({hash, text}) => hash === 'B' && text === 'READY é B',
    1000
  );
  expect(calls).toBe(3);
  expect(result).toEqual({frame: frames[2], finalFrameObserved: true, firstMatchingFrame: frames[1]});
});

test('a final screenshot completed at the deadline is retained but not marked timely', async () => {
  const frames = [
    {hash: 'A', text: 'READY ', captureStartedAtMs: 970, captureCompletedAtMs: 990},
    {hash: 'B', text: 'READY é B', captureStartedAtMs: 990, captureCompletedAtMs: 1000}
  ];
  let calls = 0;
  const result = await pollForStableFinal(
    async () => {
      if (calls >= frames.length) throw new Error('Unexpected extra capture');
      const frame = frames[calls];
      calls += 1;
      return frame;
    },
    ({hash, text}) => hash === 'B' && text === 'READY é B',
    1000
  );
  expect(result.frame).toBe(frames[1]);
  expect(result.finalFrameObserved).toBe(false);
  expect(result.firstMatchingFrame).toBe(frames[1]);
});
test('reject exposed clear, missing positive control and late observation', () => {
  const control = strip('ACPB');
  const atomic = strip('AAAB');
  expect(verifyPair(control, atomic, true).exposed).toBe(false);
  expect(() => verifyPair(control, control, true)).toThrow('Partial frame');
  expect(() => verifyPair(atomic, atomic, true)).toThrow('Insensitive');
  atomic[2].captureCompletedAtMs = 1001;
  expect(() => verifyPair(control, atomic, true)).toThrow('window');
});

test('a partial-only change is exposed in strict and non-strict comparisons', () => {
  const partialOnly = strip('AAPB');
  const control = strip('ACPB');

  expect(classify(partialOnly)).toMatchObject({exposed: true, intermediate: true});
  expect(() => verifyPair(control, partialOnly, true)).toThrow('Partial frame visible');
  expect(verifyPair(control, partialOnly, false)).toMatchObject({exposed: true, intermediate: true});
});

test('a commit first seen after the deadline is not an atomic pass', () => {
  const sync = strip('AAAB');
  sync[3].captureCompletedAtMs = 1000;
  expect(() => verifyPair(strip('ACPB'), sync, true)).toThrow('window');
  expect(verifyPair(strip('ACPB'), sync, false).captureCompletedBeforeDeadline).toBe(false);
});

test('strict comparison rejects a final frame without a stable observation before the deadline', () => {
  const sync = strip('AAAB');
  sync[3].finalFrameObserved = false;
  expect(() => verifyPair(strip('ACPB'), sync, true)).toThrow('window');
});

test('a control that jumps directly from A to B is insensitive', () => {
  expect(() => verifyPair(strip('AABB'), strip('AAAB'), true)).toThrow('Insensitive');
});

test('rejects a strip with no final change', () => {
  expect(() => classify(strip('ABCA'))).toThrow('Missing final change');
});

test('rejects a synchronized strip with a different start or end checkpoint', () => {
  const control = strip('ACPB');
  expect(() => verifyPair(control, strip('CAAB'), false)).toThrow('Endpoints differ');
  expect(() => verifyPair(control, strip('AACC'), false)).toThrow('Endpoints differ');
});

test('non-strict comparison reports visible and late updates', () => {
  const sync = strip('ACAB');
  sync[3].captureCompletedAtMs = 1000;
  expect(verifyPair(strip('ACPB'), sync, false)).toEqual({
    exposed: true,
    intermediate: true,
    captureCompletedBeforeDeadline: false,
    finalFrameObserved: true
  });
});

test('every parser checkpoint is part of the explicit filmstrip contract', () => {
  const expected = ['STABLE A', '', 'READY ', 'READY é B'];
  const pictures = expected.map((text, index) => ({file: `checkpoint-${index}.png`, text}));

  expect(JSON.stringify(expectedCheckpoints)).toBe(JSON.stringify(expected));
  expect(() => requireCheckpointText(pictures)).not.toThrow();
  for (const [index] of expected.entries()) {
    const changed = pictures.map((picture, position) =>
      position === index ? {...picture, text: `wrong checkpoint ${position}`} : picture
    );
    expect(() => requireCheckpointText(changed)).toThrow(`checkpoint-${index}.png`);
  }
});

test('only xterm.js 6.0 selects strict synchronized-update comparison', () => {
  expect(requiresStrictComparison('5.3')).toBe(false);
  expect(requiresStrictComparison('5.5')).toBe(false);
  expect(requiresStrictComparison('6.0')).toBe(true);
});

test('renderer identity changes fail the synchronized trial', () => {
  expect(() => requireRendererMatch('webgl', 'webgl')).not.toThrow();
  expect(() => requireRendererMatch('webgl', 'dom')).toThrow('Renderer changed during trial');
  expect(() => requireRendererMatch('dom', 'canvas', 'Unexpected renderer canvas')).toThrow(
    'Unexpected renderer canvas'
  );
});

test('renderer detection ignores WebGL contexts outside the active terminal', async () => {
  const cleanup = await setupHappyDom();
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'WebGL2RenderingContext');
  class FakeWebGLContext {
    isContextLost() {
      return false;
    }
  }
  const page = z
    .custom<Page>((candidate) => z.object({evaluate: z.function(), locator: z.function()}).safeParse(candidate).success)
    .parse({
      evaluate: async <Argument, Result>(query: (argument: Argument) => Result, argument: Argument) => query(argument),
      locator: (selector: string) => ({count: async () => document.querySelectorAll(selector).length})
    });
  try {
    Object.defineProperty(globalThis, 'WebGL2RenderingContext', {value: FakeWebGLContext, configurable: true});
    const active = document.createElement('section');
    active.className = 'term_active';
    const activeWrapper = document.createElement('div');
    activeWrapper.className = 'term_wrapper';
    Object.defineProperty(activeWrapper, '__reactFiber$test', {value: {stateNode: {}}});
    const rows = document.createElement('div');
    rows.className = 'xterm-rows';
    activeWrapper.append(rows);
    active.append(activeWrapper);

    const inactive = document.createElement('section');
    const inactiveWrapper = document.createElement('div');
    inactiveWrapper.className = 'term_wrapper';
    Object.defineProperty(inactiveWrapper, '__reactFiber$test', {
      value: {stateNode: {webglAddon: {_renderer: {_gl: new FakeWebGLContext()}}}}
    });
    inactive.append(inactiveWrapper);
    document.body.append(active, inactive);

    expect(await detectRenderer(page)).toBe('dom');
    rows.remove();
    expect(await detectRenderer(page)).toBe('canvas');
    active.className = '';
    inactive.className = 'term_active';
    expect(await detectRenderer(page)).toBe('webgl');
  } finally {
    if (previous) Object.defineProperty(globalThis, 'WebGL2RenderingContext', previous);
    else Reflect.deleteProperty(globalThis, 'WebGL2RenderingContext');
    cleanup();
  }
});

for (const synchronized of [true, false]) {
  test(`preserves split writes for synchronized=${synchronized}`, () => {
    expect(filmstripWrites(synchronized)).toEqual({
      initial: '\x1B[?25l\x1B[2J\x1B[HSTABLE A',
      begin: `${synchronized ? '\x1B[?2026h' : ''}\x1B[`,
      clear: '2J\x1B[H',
      prefix: 'READY ',
      leadingByte: [195],
      trailingByte: [169],
      end: ` B${synchronized ? '\x1B[?2026l' : ''}`
    });
  });
}

test('a final frame requires the parser endpoint and the applicable pixel comparison', () => {
  const frame = {hash: 'b', text: 'READY é B'};
  expect(matchesFinal({...frame, hash: 'partial'}, 'a', 'b')).toBe(false);
  expect(matchesFinal(frame, 'b', 'b')).toBe(false);
  expect(matchesFinal(frame, 'a', 'b')).toBe(true);
  expect(matchesFinal(frame, 'a', 'c')).toBe(false);
  expect(matchesFinal({...frame, text: null}, 'a', 'b')).toBe(false);
  expect(matchesFinal({...frame, text: 'READY '}, 'a', 'b')).toBe(false);
});

test('a late confirmation preserves the time of the first frame in the confirmed pair', async () => {
  const frames = [
    {hash: 'B', captureCompletedAtMs: 100},
    {hash: 'partial', captureCompletedAtMs: 140},
    {hash: 'B', captureCompletedAtMs: 950},
    {hash: 'B', captureCompletedAtMs: 1020}
  ];
  const pending = [...frames];
  const result = await pollForStableFinal(
    async () => {
      const next = pending.shift();
      if (!next) throw new Error('Excess capture');
      return next;
    },
    ({hash}) => hash === 'B',
    1000
  );
  expect(result).toEqual({frame: frames[3], firstMatchingFrame: frames[2], finalFrameObserved: true});
});

test('two identical partial images cannot qualify as a control endpoint', () => {
  const partial = strip('ACPP');
  partial[3].finalFrameObserved = false;
  expect(() => verifyPair(partial, strip('AAAP'), true)).toThrow('Unconfirmed control endpoint');
});
