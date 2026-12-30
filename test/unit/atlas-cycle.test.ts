/**
 * @file Exercise atlas cycle and pane-turnover guards with synthetic readers.
 * The tests use injected page, renderer, evidence and memory fixtures only.
 */
import {expect, test} from 'bun:test';
import fc from 'fast-check';
import {z} from 'zod';
import {fastCheckRunCount} from '../testUtils/fast-check-runs';
import {atlasEnvironmentFixture, atlasFixture} from '../testUtils/atlas-test-fixtures';
import {driveFallbackTurnover} from '../replay/atlas-commands';
import {digest} from '../replay/digest';
import {snapshot, type AtlasReader} from '../replay/atlas-queries';
import type {Probe} from '../replay/launch';
import {compareReference} from '../replay/atlas-reference';
import {defaultCyclePorts, defaultTurnoverPorts, runCycles, turnover, type CyclePorts} from '../replay/atlas-trial';
import {atlasSweep, glyphCycle, glyphPage} from '../replay/glyphs';

type CycleFixtureOptions = Readonly<{
  removed?: number;
  returned?: string;
  fault?: string;
  faultCapture?: number;
  images?: readonly string[];
  actual?: 'webgl' | 'dom' | 'canvas';
}>;

function cycleFixture({
  removed = 4,
  returned = 'original',
  fault = '',
  faultCapture = 3,
  images = ['original', 'stale'],
  actual = 'webgl'
}: CycleFixtureOptions = {}) {
  const {reader: source, evidence, files} = atlasFixture();
  const calls: string[] = [];
  let captureIndex = 0;
  let activeCapture = 0;
  const invalid = (kind: string) => activeCapture === faultCapture && fault === kind;
  const probe = z
    .custom<Probe>(
      (value) =>
        z.object({page: z.object({evaluate: z.function()}), app: z.object({evaluate: z.function()})}).safeParse(value)
          .success
    )
    .parse({
      page: {
        evaluate: async (operation: () => void, data?: string) => {
          if (data === undefined) operation();
          else calls.push(data);
        }
      },
      app: {evaluate: async () => [['Browser', invalid('memory') ? -1 : 50]]},
      rounds: 4,
      actual,
      build: {artifact: {sha256: 'reference'}}
    });
  const reader: AtlasReader = {
    ...source,
    renderer: async () => (invalid('renderer') ? (actual === 'webgl' ? 'dom' : 'webgl') : actual),
    contexts: async () => (invalid('contexts') ? Number(actual !== 'webgl') : Number(actual === 'webgl')),
    state: async () => {
      activeCapture = captureIndex++;
      const state = await source.state();
      return {
        ...state,
        events: {...state.events, observable: true, tracksRemoval: true, removed: activeCapture === 0 ? 3 : removed}
      };
    },
    image: async () => Buffer.from(images[activeCapture] ?? returned)
  };
  const cyclePorts: CyclePorts = {
    ...defaultCyclePorts,
    paint: async (_page, data) => {
      calls.push(data);
    },
    clearAtlas: async () => {
      calls.push('clear');
    }
  };
  return {probe, reader, evidence, files, calls, digestCrop: (crop: Buffer) => digest(crop), cyclePorts};
}

async function exerciseAtlas(trial: ReturnType<typeof cycleFixture>, environment = atlasEnvironmentFixture()) {
  await runCycles(trial, environment, trial.probe.rounds, trial.cyclePorts);
}

test('natural pressure precedes returns and only odd cycles clear the atlas', async () => {
  const {start, pressure} = glyphCycle();
  const natural = [...pressure, glyphPage(0)];
  const forced = [...pressure, 'clear', glyphPage(0)];
  await fc.assert(
    fc.asyncProperty(fc.integer({min: 0, max: 12}), async (rounds) => {
      const trial = cycleFixture();
      await exerciseAtlas({...trial, probe: {...trial.probe, rounds}});
      const cycles = Array.from({length: Math.max(2, rounds)}, (_, n) => (n % 2 ? forced : natural));
      expect(trial.calls).toEqual([start, ...atlasSweep(), ...cycles.flat()]);
    }),
    {numRuns: fastCheckRunCount(), seed: 346_427}
  );
}, 30_000);

test('reject a changed return image after preserving the observed frame', async () => {
  const trial = cycleFixture({returned: 'changed'});
  await expect(exerciseAtlas(trial)).rejects.toThrow('Returning page differs');
  expect(trial.files.get('0.png')).toEqual(Buffer.from('changed'));
});

test('identical stale and initial images are rejected by the cycle flow', async () => {
  const trial = cycleFixture({images: ['original', 'original']});
  await expect(exerciseAtlas(trial)).rejects.toThrow();
  expect(trial.files.get('stale.png')).toEqual(Buffer.from('original'));
});

test('an invalid environment is rejected before trace, paint or clear commands', async () => {
  const trial = cycleFixture();
  await expect(exerciseAtlas(trial, {...atlasEnvironmentFixture(), unicode: '6'})).rejects.toThrow('Unicode');
  expect(trial.calls).toEqual([]);
  expect(trial.files.size).toBe(0);
});

for (const [fault, reason] of [
  ['renderer', 'Renderer changed'],
  ['contexts', 'Wrong context count']
]) {
  test(`runCycles rejects invalid initial ${fault} after saving the initial capture`, async () => {
    const trial = cycleFixture({fault, faultCapture: 0});
    await expect(exerciseAtlas(trial)).rejects.toThrow(reason);
    expect(trial.files.has('initial.json')).toBe(true);
    expect(trial.files.has('stale.png')).toBe(false);
  });
}

test('turnover verifies the before frame after preserving the complete sequence', async () => {
  const trial = cycleFixture({fault: 'renderer', faultCapture: 0, actual: 'canvas', images: ['original']});
  await expect(turnover(trial, {...defaultTurnoverPorts, obscure: async () => async () => {}})).rejects.toThrow(
    'Renderer changed'
  );
  expect(trial.files.has('before-hide.json')).toBe(true);
  expect(trial.files.has('before-repaint.json')).toBe(true);
});

test('fallback turnover drives paint, restore, obscure and wait through injected controls', async () => {
  const {probe} = cycleFixture();
  const events: string[] = [];
  const restore = async () => {
    events.push('restore-initial');
  };
  const returned = await driveFallbackTurnover(probe, restore, {
    paint: async (_page, data) => {
      events.push(`paint:${data}`);
    },
    obscure: async () => {
      events.push('obscure');
      return async () => {
        events.push('restore-returned');
      };
    },
    waitForRendererFallback: async () => {
      events.push('wait-for-fallback');
    },
    waitForCondition: defaultTurnoverPorts.waitForCondition
  });
  await returned();
  expect(events).toEqual([
    `paint:${glyphPage(1)}`,
    `paint:${glyphPage(0)}`,
    'restore-initial',
    'obscure',
    'wait-for-fallback',
    'restore-returned'
  ]);
});

for (const count of [2, 3]) {
  test(`reject non-increasing removal count from 3 to ${count} after the reference`, async () => {
    await expect(exerciseAtlas(cycleFixture({removed: count}))).rejects.toThrow('No natural atlas removal');
  });
}

test('a fallback from a different artifact fails before the comparison launch is used', async () => {
  const {probe, evidence, reader} = cycleFixture();
  const {state} = await snapshot(reader);
  const initial = {...state, glyphHash: 'matching'};
  const observation = {before: state, restored: state, fallback: {initial, returned: initial}, artifact: 'other'};
  await expect(compareReference(probe, evidence, observation, {trialEvidence: evidence})).rejects.toThrow(
    'Missing matching fallback trial'
  );
});

// Image four is the first forced return, after the initial, stale and natural captures.
for (const [fault, reason] of [
  ['renderer', 'Renderer changed'],
  ['contexts', 'Wrong context count'],
  ['memory', 'Invalid process working sets']
]) {
  test(`runCycles rejects invalid ${fault} after persisting the forced cycle`, async () => {
    const trial = cycleFixture({fault});
    await expect(exerciseAtlas(trial)).rejects.toThrow(reason);
    expect(trial.files.get('1.json')).toContain('"forced":true');
    expect(trial.files.has('2.png')).toBe(false);
  });
}
