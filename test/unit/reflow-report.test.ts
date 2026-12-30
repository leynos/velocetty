/** @file Verify diagnostic persistence independently of Electron, the PTY and disk. */
import {expect, test} from 'bun:test';
import {screenClip, type Evidence, type Status} from '../replay/reflow/evidence';
import {persistControl} from '../replay/reflow/no-sentinel';
import {lastPtySize, observe, verdict, type Readers, type Step} from '../replay/reflow/observation';
import {fixtureDigest, primaryParagraphs} from '../replay/reflow/oracle';
import {createReport} from '../replay/reflow/report';

const identity = {
  revision: '5.3',
  actual: 'canvas',
  cycles: 10,
  webGLRendererMaxContexts: 1,
  fixtureDigest: fixtureDigest(),
  build: {
    packaged: true,
    artifact: {kind: 'app.asar', path: 'test', sha256: 'a'.repeat(64)},
    xterm: {generation: '5.3', capabilities: {hasInput: false, hasSynchronizedOutputMode: false}}
  }
} as const;
const step: Step = {phase: 'fresh', id: 'primary-original', cycle: 0, expectedWrites: 1};

function recording(cycles: number = identity.cycles) {
  const images: string[] = [];
  const reports: {status: Status}[] = [];
  const evidence: Evidence = {
    trace: async () => {},
    image: async (name) => {
      images.push(name);
    },
    report: async (data) => {
      reports.push(structuredClone(data));
    }
  };
  return {images, reports, evidence, report: createReport(evidence, {...identity, cycles})};
}

function readers(log: string): Readers {
  return {
    snapshot: async () => ({
      columns: 12,
      rows: 6,
      buffer: 'normal',
      cursor: [8, 5],
      scrollback: 2,
      lines: primaryParagraphs.map((text) => ({wrapped: false, text, cells: []})),
      writes: [{data: '', lag: 0}],
      frames: [],
      font: 'test',
      scale: 1
    }),
    notifications: async () => log,
    renderer: async () => 'canvas',
    selection: async () => 'abc',
    wait: async (condition) => {
      if (!(await condition())) throw new Error('deadline');
    }
  };
}

for (const actual of ['canvas', 'webgl'] as const) {
  test(`renderer drift from ${actual} to dom fails an otherwise matching checkpoint`, async () => {
    const observed = await observe({...readers('6 12'), renderer: async () => 'dom'});
    expect(verdict(step, observed, actual)).toEqual([`Renderer changed from ${actual} to dom`]);
    expect(verdict(step, observed, 'dom')).toEqual([]);
  });
}

for (const [cycles, count] of [
  [1, 20],
  [10, 173]
] as const) {
  test(`only a complete ${count}-checkpoint report can pass`, async () => {
    const observed = await observe(readers('6 9\n6 12\n'));
    const {report, images, reports} = recording(cycles);
    const differences = verdict(step, observed, identity.actual);
    expect(differences).toEqual([]);
    for (let n = 1; n < count; n++) await report.persist(step, observed, differences);
    expect(reports[0]).toMatchObject({status: 'running', samples: [step]});
    const error = `Expected ${count} checkpoints, recorded ${count - 1}`;
    await expect(report.pass({})).rejects.toThrow(error);
    expect(reports.at(-1)).toMatchObject({status: 'mismatch', error});
    expect(reports.some(({status}) => status === 'pass')).toBe(false);
    await report.persist(step, observed, []);
    await report.pass({});
    expect(reports.at(-1)).toMatchObject({status: 'pass'});
    expect(images).toHaveLength(cycles === 1 ? 20 : 0);
  });
}

test('a changed selection saves a mismatch and screenshot during stress', async () => {
  const {report, images, reports} = recording();
  const observed = {...(await observe(readers('6 12'))), selection: ''};
  await report.persist(step, observed, verdict(step, observed, identity.actual));
  expect(reports[0]).toMatchObject({status: 'mismatch', samples: [{differences: ['selection']}]});
  expect(images).toEqual(['00-fresh-primary-original.png']);
});

test('a failed PTY wait records the expected and observed sizes, log and failing frame', async () => {
  const {report, images, reports} = recording();
  const observed = await observe(readers('6 9\n'));
  await report.persist(step, observed, verdict(step, observed, identity.actual));
  expect(reports[0]).toMatchObject({
    status: 'pty-failed',
    notifications: '6 9\n',
    samples: [{expectedPtySize: '6 12', ptySize: '6 9', ptyError: 'Error: deadline', state: {columns: 12}}]
  });
  expect(images).toEqual(['00-fresh-primary-original.png']);
});

test('an empty or malformed PTY log is explicit', () => {
  for (const log of ['', '\n', '6 9\n6']) expect(() => lastPtySize(log)).toThrow('Missing or malformed PTY size');
});

test('a failed splitter preserves the preceding checkpoint', async () => {
  const {report, images, reports} = recording();
  await report.persist(step, await observe(readers('6 12')), []);
  await report.splitterFailed(new Error('fit'));
  expect(reports[1]).toMatchObject({status: 'splitter-failed', error: 'Error: fit', samples: [{id: step.id}]});
  expect(images).toEqual(['splitter-failed.png']);
});

test('only the exact active final-line loss is a known gap', async () => {
  const {evidence, reports} = recording();
  const before = primaryParagraphs.slice(0, -1);
  const after = [...before.slice(0, -1), 'TAIL123459'];
  await persistControl(evidence, identity, before, after);
  await persistControl(evidence, identity, before, before);
  await persistControl(evidence, identity, after, after);
  expect(reports.map((r) => r.status)).toEqual(['known-baseline-gap', 'changed-baseline', 'changed-baseline']);
});

const fit = {columns: 12, rows: 20, paneHeight: 400, paneWidth: 120, cellWidth: 10};
const released: Step = {...step, id: 'primary-restored', phase: 'released', heldFit: fit, fit};

async function releasedPrimary() {
  const ports = readers('20 12');
  const state = await ports.snapshot();
  return observe({...ports, snapshot: async () => ({...state, rows: 20, cursor: [8, 7], scrollback: 0})});
}

test('release rejects row drift even when the terminal, fit and PTY agree', async () => {
  const sample = await releasedPrimary();
  expect(verdict(released, sample, 'canvas')).toEqual([]);
  const changed = {...released, heldFit: {...fit, rows: 21}};
  expect(verdict(changed, sample, 'canvas')).toEqual(['row count changed on release']);
  const missing: Step = {...step, id: 'primary-restored', phase: 'released', fit};
  expect(verdict(missing, sample, 'canvas')).toEqual(['missing release geometry']);
});

test('a release-only mismatch preserves the sentinel, placement and size findings', async () => {
  const {report, reports, images} = recording();
  const {state, ...sample} = await releasedPrimary();
  const altered = {
    ...sample,
    ptySize: '20 9',
    state: {...state, lines: state.lines.slice(0, -1), cursor: [8, 5], scrollback: 2}
  };
  const differences = verdict(released, altered, 'canvas');
  expect(differences).toEqual(['logical lines', 'PTY size notification', 'cursor', 'scrollback']);
  await report.persist(released, altered, differences);
  expect(reports[0]).toMatchObject({
    status: 'mismatch',
    samples: [{phase: 'released', fit, heldFit: fit, differences}]
  });
  expect(images).toEqual(['00-released-primary-restored.png']);
});

test('capture includes all six rows at the packaged page zoom', () => {
  const screen = {x: 13.997, y: 45.989, width: 160, height: 105};
  expect(screenClip(screen, 1.2)).toEqual({x: 17, y: 55, width: 192, height: 126});
  expect(screenClip({...screen, width: 120}, 1.2)).toEqual({x: 17, y: 55, width: 144, height: 126});
});
