/** @file Exercise the native display checklist and rejection of incomplete packaged evidence. */
import {expect, test} from 'bun:test';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {checklist, expand, key, manifest, platforms, regressions, trial} from '../replay/hidpi/qualification/matrix';
import {checkBackend, checkBacking, checkZoom, type ZoomStep} from '../replay/hidpi/qualification/geometry';
import {checkZoomCells, checkZoomSequence} from '../replay/hidpi/qualification/zoom-sequence';
import {
  checkSize,
  chromeGaps,
  type ChromeObservation,
  limitations,
  terminal
} from '../replay/hidpi/qualification/observation';
import {checkWorkload, fourPane} from '../replay/hidpi/qualification/workload';
import {geometry, grid, normalizedCellDigest} from '../replay/hidpi/grid';
import {digest} from '../replay/hidpi/raster';

const target = {platform: 'wslg', renderer: 'dom', percent: 200} as const;
const bundle = 'a'.repeat(64);
const recorded = trial.parse({
  ...target,
  status: 'recorded',
  terminal: 'missing',
  bundle,
  display: 'native',
  gpu: 'hardware',
  version: '6.0.0',
  hardware: 'fixture'
});

test('the plan preserves unsupported targets and never silently drops missing hosts', () => {
  const rows = checklist();
  expect(new Set(rows.map((row) => key(row))).size).toBe(60);
  const hold = {...target, status: 'unsupported', reason: 'compositor offers only 100%'} as const;
  const expanded = expand([hold]);
  expect(expanded).toContainEqual(hold);
  expect(expanded.filter((row) => row.status === 'untested')).toHaveLength(59);
  expect(() => expand([hold, recorded])).toThrow('Duplicate');
  for (const row of [
    {...hold, reason: ' '},
    {...hold, percent: 130},
    {...recorded, renderer: 'canvas'},
    {...recorded, bundle: 'a'}
  ]) {
    const result = manifest.safeParse({rows: [row]});
    expect(result.success).toBe(false);
  }
});

const metrics = (value: number) => ({parserMs: value, frameMs: value, restoreMs: value, workingSetMiB: value});
for (const field of ['parserMs', 'frameMs', 'restoreMs', 'workingSetMiB'] as const) {
  test(`${field} uses all three paired medians with a strict 20% boundary`, () => {
    const pair = (baseline: number, candidate: number) => ({
      baseline: metrics(baseline),
      candidate: {...metrics(baseline), [field]: candidate}
    });
    const passing = [pair(50, 1000), pair(100, 120), pair(150, 110)];
    const failing = passing.with(1, pair(100, 121));
    expect(regressions({idle: true, pairs: passing})).toEqual([]);
    expect(regressions({idle: true, pairs: failing})).toEqual([field]);
  });
}

const report = terminal.parse({
  requested: {renderer: 'dom', args: ['--force-device-scale-factor=2', '--use-angle=swiftshader']},
  window: {
    packaged: true,
    versions: {electron: '45', chromium: '156'},
    backend: 'wayland',
    scaleFactor: 2,
    contentSize: [800, 400],
    zoom: 1,
    gpu: {gpu_compositing: 'enabled'},
    x11: false,
    wayland: {attached: true}
  },
  pane: {renderer: 'dom', dpr: 2, drawingBuffers: []},
  physical: {width: 1600, height: 800},
  fixture: {sha256: digest(grid)},
  frames: [bundle, bundle, bundle],
  deviations: [0, 0],
  tolerance: 0,
  host: null,
  control: null,
  cells: bundle
});
test('backend, protocol, renderer and DPR must match the requested native trial', () => {
  expect(() => checkBackend(recorded, report)).not.toThrow();
  expect(() => checkBackend(recorded, {...report, window: {...report.window, backend: 'x11'}})).toThrow(
    'Wrong compositor'
  );
  expect(() => checkBackend(recorded, {...report, window: {...report.window, wayland: {attached: false}}})).toThrow(
    'No Wayland buffer'
  );
  expect(() => checkBackend(recorded, {...report, pane: {...report.pane, renderer: 'webgl'}})).toThrow(
    'Wrong renderer'
  );
  expect(() => checkBackend(recorded, {...report, requested: {...report.requested, renderer: 'webgl'}})).toThrow(
    'Wrong renderer'
  );
  expect(() => checkBackend(recorded, {...report, pane: {...report.pane, dpr: 1.75}})).toThrow('DPR mismatch');
});
test('matching dimensions and enabled compositing cannot promote a synthetic run', () => {
  checkSize(report.window, report.physical, 200);
  expect(() => checkSize(report.window, report.physical, 100)).toThrow('negotiated');
  expect(() => checkSize(report.window, {width: 1599, height: 800}, 200)).toThrow('geometry');
  checkSize({...report.window, scaleFactor: 1.75}, {width: 1401, height: 700}, 175);
  const gaps = limitations({...recorded, version: '5.3.0'}, report);
  expect(gaps).toEqual([
    'legacy runtime',
    'forced scale',
    'software control',
    'image layer not qualified',
    'missing host pair',
    'missing chrome',
    'missing enlarged control'
  ]);
});

const controls: ChromeObservation = {
  backend: report.window.backend,
  electron: report.window.versions.electron,
  forced: true,
  setup: 'rpc',
  enlarged: 0
};

test('chrome qualification requires a nonzero enlarged control only at 200%', () => {
  const {window} = report;
  expect(chromeGaps(null, window, 200)).toEqual([]);
  expect(chromeGaps(controls, window, 200)).toEqual([
    'forced chrome scale',
    'missing enlarged chrome control',
    'keyboard interaction unverified'
  ]);
  const native = {...controls, forced: false, setup: 'shortcuts', enlarged: undefined} as const;
  expect(chromeGaps(native, window, 200)).toEqual(['missing enlarged chrome control']);
  expect(chromeGaps(native, window, 175)).toEqual([]);
  expect(chromeGaps({...native, enlarged: 1}, window, 200)).toEqual([]);
});

test('mismatched chrome is rejected before reporting qualification gaps', () => {
  const wrongVersion = {...controls, electron: '44'};
  expect(() => chromeGaps({...wrongVersion, backend: 'x11'}, report.window, 200)).toThrow('Chrome backend mismatch');
  expect(() => chromeGaps(wrongVersion, report.window, 200)).toThrow('Electron version mismatch');
});

function temporaryFolder() {
  const folder = mkdtempSync(path.join(tmpdir(), 'display-matrix-'));
  return {
    folder,
    [Symbol.dispose]() {
      rmSync(folder, {recursive: true, force: true});
    }
  };
}

test('the zoom audit accepts each explicit matrix platform default sequence', () => {
  const defaults = {
    'linux-wayland': 1.2,
    'linux-x11': 1.2,
    wslg: 1.2,
    windows: 1,
    macos: 1
  } satisfies Record<(typeof platforms)[number], number>;

  for (const platform of platforms) {
    const initial = defaults[platform];
    const observed = [initial, initial / 1.2, initial, initial / 1.2, initial];
    expect(() => checkZoomSequence(platform, initial, observed)).not.toThrow();
  }
});

test('the zoom audit rejects wrong platform defaults and mismatched transitions', () => {
  const linuxSequence = [1.2, 1, 1.2, 1, 1.2];
  const windowsSequence = [1, 1 / 1.2, 1, 1 / 1.2, 1];

  expect(() => checkZoomSequence('windows', 1.2, linuxSequence)).toThrow('Unexpected platform default zoom');
  expect(() => checkZoomSequence('linux-wayland', 1, windowsSequence)).toThrow('Unexpected platform default zoom');
  expect(() => checkZoomSequence('windows', 1, [1, 1, 1, 1, 1])).toThrow('Missing zoom transition');
});

test('the zoom audit requires the initial reading and each return to baseline', () => {
  const cycle = [1.2, 1, 1.2, 1, 1.2];
  expect(() => checkZoomSequence('wslg', 1.2, cycle.slice(1))).toThrow('Missing zoom transition');
  expect(() => checkZoomSequence('wslg', 1.2, cycle.with(0, 1))).toThrow('Initial zoom mismatch');
  expect(() => checkZoomSequence('wslg', 1.2, cycle.with(4, 1))).toThrow('Missing zoom transition');
});

test('zoom cells must match the verified trial even when every cycle step agrees', () => {
  const rows = Array.from({length: geometry.rows}, () => ({
    text: 'fixture',
    cells: Array.from({length: geometry.columns}, () => ['x', 1, 'white'])
  }));
  const baseline = normalizedCellDigest(rows);
  const fitted = [...rows.map((row) => ({...row, cells: [...row.cells, [' ']]})), rows[0]];
  expect(normalizedCellDigest(fitted)).toBe(baseline);

  const damaged = rows.map((row, index) => (index === 0 ? {...row, cells: row.cells.with(0, ['x', 1, 'red'])} : row));
  const wrong = normalizedCellDigest(damaged);
  expect(wrong).not.toBe(baseline);
  expect(() =>
    checkZoomCells(
      baseline,
      Array.from({length: 5}, () => baseline)
    )
  ).not.toThrow();
  expect(() =>
    checkZoomCells(
      baseline,
      Array.from({length: 5}, () => wrong)
    )
  ).toThrow('Cells changed under zoom');
});

test('the CLI holds incomplete audits and rejects contradictory manifests', () => {
  using root = temporaryFolder();
  const file = path.join(root.folder, 'input.json');
  const run = (rows: unknown[]) => {
    writeFileSync(file, JSON.stringify({rows}));
    return Bun.spawnSync([process.execPath, 'test/replay/hidpi/qualification/run.ts', 'audit', file]);
  };
  const response = run([{...recorded, terminal: root.folder}]);
  expect(response.exitCode).toBe(1);
  const output = response.stdout.toString();
  expect(output).toContain('"failed"');
  expect(output).not.toContain(root.folder);
  expect(run([recorded, recorded]).exitCode).toBe(2);
});

for (const workloadBundle of [bundle, 'b'.repeat(64)]) {
  test(`an unreadable workload reports package mismatch independently (match=${workloadBundle === bundle})`, () => {
    using root = temporaryFolder();
    const missing = path.join(root.folder, 'missing-workload');
    const file = path.join(root.folder, 'input.json');
    writeFileSync(file, JSON.stringify({rows: [recorded], fourPane: {folder: missing, bundle: workloadBundle}}));
    const response = Bun.spawnSync([process.execPath, 'test/replay/hidpi/qualification/run.ts', 'audit', file]);
    expect(response.exitCode).toBe(1);
    const result = JSON.parse(response.stdout.toString());
    expect(result.stress).toBeNull();
    expect(result.holds).toContain('Four-pane evidence missing');
    expect(result.holds.includes('Workload package absent from display trials')).toBe(workloadBundle !== bundle);
    expect(response.stdout.toString()).not.toContain(missing);
  });
}

test('four-pane recovery needs a full timeline, validated sentinels and bounded contexts', async () => {
  using root = temporaryFolder();
  const state = Array.from({length: 4}, (_, index) => ({lines: [`PANE-${index}-OK`]}));
  const checkpoint = {state, contexts: 2, hashes: Array.from({length: 4}, () => bundle)};
  const events = [
    {label: 'initial', ...checkpoint},
    {label: 'restored', ...checkpoint},
    {recovered: [true, true, true, true]},
    {duration: 1_801_000, inputToTwoFrames: {count: 181, p95: 40}, restores: {count: 31, p95: 90}, final: checkpoint},
    {complete: true}
  ];
  writeFileSync(path.join(root.folder, 'events.json'), JSON.stringify({backend: 'webgl', events}));
  const transition = {divider: {before: '50', after: '52'}, minimized: true, restored: 50};
  const samples = Array.from({length: 181}, (_, step) => ({
    state,
    contexts: 2,
    elapsed: step * 10_000,
    step,
    transition: step % 6 === 0 ? transition : null
  }));
  const save = () =>
    writeFileSync(path.join(root.folder, 'samples.jsonl'), samples.map((sample) => JSON.stringify(sample)).join('\n'));
  save();
  const result = await fourPane(root.folder);
  expect(result.transitions).toBe(31);
  expect(checkWorkload({...result, maxGapMs: 30_000}, [])).toEqual([]);
  expect(checkWorkload({...result, contexts: 0}, [])).toEqual(['No live WebGL contexts sampled']);
  expect(checkWorkload({...result, maxGapMs: 30_001}, [])).toEqual(['Sampling gap exceeded three intervals']);
  const response = Bun.spawnSync([process.execPath, 'test/replay/hidpi/qualification/run.ts', 'workload', root.folder]);
  expect(response.exitCode).toBe(0);
  expect(JSON.parse(response.stdout.toString())).toEqual(result);
  for (const index of [0, 1]) {
    const corrupted = events.with(index, {
      ...checkpoint,
      label: index === 0 ? 'initial' : 'restored',
      state: [{lines: ['PANE-0-missing']}, ...state.slice(1)]
    });
    writeFileSync(path.join(root.folder, 'events.json'), JSON.stringify({backend: 'webgl', events: corrupted}));
    await expect(fourPane(root.folder)).rejects.toThrow('Missing pane sentinel');
  }
  writeFileSync(path.join(root.folder, 'events.json'), JSON.stringify({backend: 'webgl', events}));
  samples[1].contexts = 3;
  save();
  await expect(fourPane(root.folder)).rejects.toThrow();
  samples[1].contexts = 2;
  samples.pop();
  save();
  await expect(fourPane(root.folder)).rejects.toThrow('count');
});

test('backing and zoom guards compare the live WebGL viewport with the measured device scale', () => {
  const viewport = {width: 800, height: 400};
  const scale = {viewport, expected: viewport, measuredBacking: true, imageNative: false};
  const pane = {...report.pane, renderer: 'webgl', drawingBuffers: [viewport]};
  const webgl = {...report, pane, scale};
  checkBacking(webgl);
  expect(() => checkBacking(report)).toThrow('Missing backing');
  expect(() => checkBacking({...webgl, pane: {...pane, drawingBuffers: []}})).toThrow('count');
  expect(() => checkBacking({...webgl, pane: {...pane, drawingBuffers: [{...viewport, width: 799}]}})).toThrow(
    'Stale drawing'
  );
  const sample: ZoomStep = {
    hash: bundle,
    measured: scale,
    telemetry: {
      selection: 'HIDPI-END',
      range: {start: {x: 0, y: 13}, end: {x: 9, y: 13}},
      dpr: [1, 2],
      frames: 2,
      longestFrameMs: 12
    }
  };
  checkZoom(sample, webgl, 1);
  expect(() => checkZoom(sample, webgl, 1.2)).toThrow('Wrong zoom');
  expect(() => checkZoom(sample, report, 1)).toThrow('Changed zoom renderer');
  const stale = {...scale, expected: {...viewport, width: 803}};
  expect(() => checkZoom({...sample, measured: stale}, webgl, 1)).toThrow('Stale text');
});
