/**
 * @file Verify that context evidence survives failure before comparison and stays bounded.
 * The journal exercises failure retention so an interrupted recovery still identifies the last completed stage.
 */
import {expect, spyOn, test} from 'bun:test';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {retainContextEvidence, type ContextJournal} from '../replay/recovery-evidence';
import {sampleContexts} from '../replay/pressure';
import {z} from 'zod';
import {settledContexts} from '../replay/settled-contexts';

const series = z.object({counts: z.array(z.number()), peak: z.number(), observations: z.number()});
const pair = z.object({mounted: z.number(), reported: z.number(), unownedWebGL: z.number()});
const contextEvidence = z.object({
  delivery: series,
  restore: series,
  sampledPeak: z.number(),
  pairs: z.array(pair)
});

async function failedRun<T>(run: (data: ContextJournal) => Promise<T>, message: string) {
  const dir = await mkdtemp(path.join(tmpdir(), 'context-failure-'));
  try {
    await expect(retainContextEvidence(dir, 'over-pool', run)).rejects.toThrow(message);
    const text = await readFile(path.join(dir, 'over-pool-contexts.json'), 'utf8');
    return contextEvidence.parse(JSON.parse(text));
  } finally {
    await rm(dir, {recursive: true, force: true});
  }
}

for (const phase of ['delivery', 'restore'] as const) {
  test(`${phase} failure retains bounded readings and the late peak`, async () => {
    const result = await failedRun(async (data) => {
      const operation = Promise.withResolvers<void>();
      let count = 0;
      return sampleContexts(operation.promise, data[phase], async () => {
        const n = count++;
        if (n === 121) operation.reject(new Error('parser timeout'));
        return n === 120 ? 2 : 1;
      });
    }, 'parser timeout');
    expect(result[phase].counts).toEqual(Array.from({length: 120}, () => 1));
    expect(result[phase].observations).toBeGreaterThan(120);
    expect(result[phase].peak).toBe(2);
    expect(result.sampledPeak).toBe(2);
  });
}

test('a failed read retains the preceding observation', async () => {
  const result = await failedRun(async (data) => {
    const operation = Promise.withResolvers<void>();
    let count = 0;
    return sampleContexts(operation.promise, data.restore, async () => {
      if (count++ === 0) return 1;
      operation.resolve();
      throw new Error('context unavailable');
    });
  }, 'context unavailable');
  expect(result.restore).toEqual({counts: [1], peak: 1, observations: 1});
});

test('a failure to settle retains all twelve alternating pairs', async () => {
  let current = 0;
  const result = await failedRun(
    (data) =>
      settledContexts(
        async () => [1 + (current++ % 2), {contexts: {current: 1, peak: 1}, unownedWebGL: 0}],
        async () => {},
        data.pair
      ),
    'did not settle'
  );
  expect(result.pairs).toEqual(
    Array.from({length: 12}, (_, i) => ({mounted: 1 + (i % 2), reported: 1, unownedWebGL: 0}))
  );
  expect(result.sampledPeak).toBe(2);
});

test('failure to retain context evidence cannot replace a replay failure', async () => {
  const original = new Error('stale restore picture');
  const warning = spyOn(console, 'warn').mockImplementation(() => {});
  const directory = await mkdtemp(path.join(tmpdir(), 'missing-recovery-'));
  try {
    const run = retainContextEvidence(path.join(directory, 'missing'), 'hidden', async () => {
      throw original;
    });
    await expect(run).rejects.toBe(original);
    expect(warning).toHaveBeenCalledWith(
      'Could not retain recovery context evidence',
      {mode: 'hidden'},
      expect.objectContaining({code: 'ENOENT'})
    );
  } finally {
    warning.mockRestore();
    await rm(directory, {recursive: true, force: true});
  }
});
