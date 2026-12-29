/**
 * @file Drive the actual region verdict and persistence path with controlled checkpoint inputs.
 * No display or renderer internals are needed to inject a stale guard or stored line.
 */
import {expect, test} from 'bun:test';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {failureReport, writeCycle, ReplayMismatch} from '../replay/scrolling-region/evidence';
import {inkRows, measurePicture} from '../replay/scrolling-region/pixels';
import {buildScrollingRegionTrace, geometry} from '../replay/scrolling-region/oracle';
import {runCycle} from '../replay/scrolling-region/runner';
import {observeCheckpoint, replay, verdict} from '../replay/scrolling-region/verdict';

const steps = buildScrollingRegionTrace();
const step = steps[12];
const build = {
  buildRoot: 'candidate',
  requestedRenderer: 'dom',
  backend: 'dom',
  xterm: '6.0.0',
  electron: '45.2.1'
} as const;

function reading() {
  const lines = ['TOP', ...step.expected.rows].map((text) => ({
    text,
    cells: Array.from({length: geometry.columns}, (_, index) => [
      text[index] ?? '',
      1,
      -1,
      -1,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0
    ])
  }));
  return {
    state: {
      lines,
      columns: geometry.columns,
      rows: geometry.rows,
      cursor: [0, 7],
      scrollback: 1,
      writes: [{data: 'input'}]
    },
    visual: {picture: 'hash', guards: {0: 'baseline'}, metrics: {stride: 21, textHeight: 13, firstTextTop: 4}},
    png: Buffer.from('image'),
    delivered: Buffer.from('input')
  };
}

test('read-only verdict compares both stored text and visible attributes', () => {
  const input = reading();
  const baseline = {0: 'baseline'};
  const original = JSON.stringify({step, input, baseline});
  expect(verdict(step, input, baseline).differences).toEqual([]);
  expect(JSON.stringify({step, input, baseline})).toBe(original);
  input.state.lines[0].text = 'OLD';
  input.state.lines[1].cells[6][5] = 1;
  expect(verdict(step, input, baseline).differences).toEqual([
    'stored scrollback rows differ',
    expect.stringContaining('attributes at row 1, column 7')
  ]);
});

test('replay establishes a fresh baseline and stops at the first altered guard', async () => {
  const setup = {...step, baseline: true};
  const stale = reading();
  stale.visual.guards[0] = 'stale';
  const result = await replay([setup, step, step], async (current) => (current.baseline ? reading() : stale));
  expect(result.captures.map((item) => item.checkpoint.differences)).toEqual([
    [],
    ['guard row 1 changed in the picture']
  ]);
});

test('only mismatched scrollback writes a mismatch report', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'region-verdict-'));
  try {
    const input = reading();
    const setup = {...step, baseline: true};
    const clean = await replay([setup], async () => input);
    await writeCycle(clean, dir, build);
    expect(await Bun.file(path.join(dir, 'mismatch.json')).exists()).toBe(false);
    input.state.lines[0].text = 'OLD';
    const corrupt = await replay([setup], async () => input);
    await expect(writeCycle(corrupt, dir, build)).rejects.toBeInstanceOf(ReplayMismatch);
    const json = await readFile(path.join(dir, 'mismatch.json'), 'utf8');
    expect(JSON.parse(json)).toMatchObject({expected: {storedRows: ['TOP']}, actual: {storedRows: ['OLD']}});
  } finally {
    await rm(dir, {recursive: true, force: true});
  }
});

test('scanline detection sees the last pixel but ignores subthreshold changes', () => {
  const rgba = [0, 0, 0, 255, 0, 29, 0, 255, 0, 0, 0, 255, 0, 0, 31, 255];
  expect(inkRows({width: 2, height: 2, rgba})).toEqual([false, true]);
});

const setupStep = {...step, id: 'earlier', baseline: true};
const failedStep = {...step, id: 'failed', baseline: false};
type Subject = ReturnType<typeof reading>;

async function blankPicture({png}: Subject) {
  return measurePicture(failedStep, png, async () => ({width: 1, height: 1, rgba: [0, 0, 0, 255]}));
}

async function failureEvidence(read: () => ReturnType<typeof observeCheckpoint>) {
  const dir = await mkdtemp(path.join(tmpdir(), 'scrolling-evidence-'));
  try {
    const cycle = await replay([setupStep, failedStep, step], (current) =>
      current.baseline ? Promise.resolve(reading()) : read()
    );
    const failure = await writeCycle(cycle, dir, build).catch((error: unknown) => error);
    const history = await Bun.file(path.join(dir, 'observations.json')).json();
    expect(history).toMatchObject({
      ...build,
      samples: [
        {
          id: 'earlier',
          expected: setupStep.expected,
          actual: {storedRows: ['TOP']},
          visual: {picture: 'hash'},
          differences: []
        },
        {id: 'failed'}
      ]
    });
    expect(await readFile(path.join(dir, 'earlier.png'))).toEqual(reading().png);
    const mismatch = Bun.file(path.join(dir, 'mismatch.json'));
    const picture = Bun.file(path.join(dir, 'failed.png'));
    return {
      failure: failureReport(failure),
      sample: history.samples[1],
      mismatch: (await mismatch.exists()) ? await mismatch.json() : null,
      picture: (await picture.exists()) ? await readFile(path.join(dir, 'failed.png')) : null
    };
  } finally {
    await rm(dir, {recursive: true, force: true});
  }
}

test('a blank PNG preserves the clean terminal verdict and earlier checkpoints as infrastructure evidence', async () => {
  const input = reading();
  const result = await failureEvidence(() =>
    observeCheckpoint(
      input.delivered,
      async () => input.state,
      () => blankPicture(input)
    )
  );
  expect(result.failure).toMatchObject({...build, status: 'infrastructure_failure'});
  expect(result.sample).toMatchObject({
    expected: step.expected,
    actual: {storedRows: ['TOP']},
    visual: null,
    differences: [],
    observationErrors: [expect.stringContaining('Cannot measure four text rows')]
  });
  expect(result.picture).toEqual(input.png);
  expect(result.mismatch).toBeNull();
});

test('a corrupt scrollback survives a concurrent picture measurement error', async () => {
  const input = reading();
  input.state.lines[0].text = 'OLD';
  const result = await failureEvidence(() =>
    observeCheckpoint(
      input.delivered,
      async () => input.state,
      () => blankPicture(input)
    )
  );
  expect(result.failure).toMatchObject({...build, status: 'unclassified_mismatch'});
  expect(result.mismatch).toMatchObject({
    ...build,
    expected: step.expected,
    actual: {storedRows: ['OLD']},
    visual: null,
    differences: ['stored scrollback rows differ'],
    observationErrors: [expect.stringContaining('Cannot measure four text rows')]
  });
  expect(result.picture).toEqual(input.png);
});

test('a screenshot failure cannot suppress a byte discrepancy or invent a PNG', async () => {
  const input = reading();
  input.state.writes[0].data = 'other';
  const result = await failureEvidence(() =>
    observeCheckpoint(
      input.delivered,
      async () => input.state,
      async () => {
        throw new Error('no screen');
      }
    )
  );
  expect(result.failure).toMatchObject({status: 'unclassified_mismatch'});
  expect(result.mismatch).toMatchObject({
    actual: {storedRows: ['TOP']},
    visual: null,
    differences: ['delivered bytes differ from the fixture prefix'],
    observationErrors: ['Picture: Error: no screen']
  });
  expect(result.picture).toBeNull();
});

test('a terminal snapshot failure cannot suppress an independent guard comparison', async () => {
  const input = reading();
  input.visual.guards[0] = 'stale';
  const result = await failureEvidence(() =>
    observeCheckpoint(
      input.delivered,
      async () => {
        throw new Error('no buffer');
      },
      async () => ({png: input.png, visual: input.visual})
    )
  );
  expect(result.failure).toMatchObject({status: 'unclassified_mismatch'});
  expect(result.mismatch).toMatchObject({
    actual: null,
    visual: input.visual,
    differences: ['guard row 1 changed in the picture'],
    observationErrors: ['Terminal snapshot: Error: no buffer']
  });
  expect(result.picture).toEqual(input.png);
});

test('matching guard hashes carry the baseline and measured spacing into the next checkpoint', async () => {
  const input = reading();
  const result = await replay([setupStep, step, {...step, id: 'later'}], async (current, metrics) => {
    expect(metrics).toBe(current.baseline ? undefined : input.visual.metrics);
    return input;
  });
  expect(result.error).toBeUndefined();
  expect(result.captures.map(({checkpoint}) => [checkpoint.id, checkpoint.differences])).toEqual([
    [setupStep.id, []],
    [step.id, []],
    ['later', []]
  ]);
});

test('cycle reads a snapshot without mutating it even when picture decoding fails', async () => {
  const input = reading();
  const original = structuredClone(input.state);
  const events: string[] = [];
  const record = async (label: string) => {
    events.push(label);
  };
  const unexpected = async () => {
    await record('unexpected handshake');
    throw new Error('unexpected handshake');
  };
  const result = await runCycle(
    {
      reset: () => record('reset'),
      settle: () => record('settle'),
      delivery: {
        handshake: unexpected,
        deliver: unexpected,
        deliverChunks: async () => {
          await record('deliver');
          return input.delivered;
        }
      },
      snapshot: async () => {
        await record('snapshot');
        return Object.freeze(input.state);
      },
      capture: {
        captureScreen: async () => {
          await record('capture');
          return input.png;
        },
        decode: async () => {
          await record('decode');
          throw new Error('bad PNG');
        }
      }
    },
    -1
  );
  expect(events).toEqual(['reset', 'deliver', 'settle', 'snapshot', 'capture', 'decode']);
  expect(input.state).toEqual(original);
  expect(result.captures[0].checkpoint.actual?.storedRows).toEqual(['TOP']);
  expect(result.captures[0].png).toEqual(input.png);
  expect(result.error).toBeInstanceOf(Error);
});
