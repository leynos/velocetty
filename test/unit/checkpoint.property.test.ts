/**
 * @file Generate failures across the 60 PTY checkpoints and the capture lifecycle.
 * Check the acknowledgement boundary and cleanup order independently of the renderer.
 */
import {expect, test} from 'bun:test';
import fc from 'fast-check';
import {fastCheckRunCount} from '../testUtils/fast-check-runs';
import {collectCheckpoints} from '../replay/pty-screens';
import {pinGrid, runCapture} from '../replay/capability-session';
import baseline from '../replay/cursor-5.3.json';

const keys = [0, 120, 960].flatMap((rate) => Object.keys(baseline).map((name) => `${rate}-${name}`));

test('a failed PTY read stops at that checkpoint and acknowledges only previous screens', async () => {
  expect(keys).toHaveLength(60);
  await fc.assert(
    fc.asyncProperty(fc.integer({min: 0, max: keys.length - 1}), async (index) => {
      const waits: string[] = [];
      const reads: string[] = [];
      const acknowledged: string[] = [];
      const capture = collectCheckpoints({
        wait: async (key) => {
          waits.push(key);
        },
        read: async () => {
          const key = waits.at(-1);
          if (!key) throw new Error('Read before wait');
          reads.push(key);
          if (key === keys[index]) throw new Error(`failed ${key}`);
          return [];
        },
        acknowledge: async (key) => {
          acknowledged.push(key);
        }
      });
      await expect(capture).rejects.toThrow(`failed ${keys[index]}`);
      expect(waits).toEqual(keys.slice(0, index + 1));
      expect(reads).toEqual(waits);
      expect(acknowledged).toEqual(keys.slice(0, index));
    }),
    {seed: 353_060, numRuns: fastCheckRunCount()}
  );
});

const stages = ['prepare', 'identify', 'animate', 'measure', 'verify'] as const;

test('all failure stages retain evidence and restore the original resize before propagating', async () => {
  await fc.assert(
    fc.asyncProperty(fc.constantFrom(...stages), async (failed) => {
      const events: string[] = [];
      const term = {resize: () => {}};
      const original = term.resize;
      const stage = (name: (typeof stages)[number]) => {
        events.push(name);
        if (failed === name) throw new Error(`failed ${name}`);
      };
      const capture = runCapture({
        prepare: async () => {
          stage('prepare');
          return pinGrid(term);
        },
        identify: async () => stage('identify'),
        animate: async () => stage('animate'),
        measure: async () => stage('measure'),
        retain: async () => {
          events.push('retain');
          expect(term.resize).toBe(original);
        },
        verify: async () => stage('verify')
      });
      await expect(capture).rejects.toThrow(`failed ${failed}`);
      expect(term.resize).toBe(original);
      const expected = stages.slice(0, stages.indexOf(failed) + 1).filter((name) => name !== 'verify');
      expect(events).toEqual([...expected, 'retain', ...(failed === 'verify' ? ['verify'] : [])]);
    }),
    {seed: 353_005, numRuns: fastCheckRunCount()}
  );
});
