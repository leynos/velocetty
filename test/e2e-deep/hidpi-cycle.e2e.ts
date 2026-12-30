/** @file Exercise the opt-in scale cycle and its rejection of changed selections. */
import {execFile} from 'node:child_process';
import {readFile, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {promisify} from 'node:util';
import {expect, test} from 'playwright/test';

import {inspectCycle, inspectGrid} from '../replay/hidpi/qualification/inspect';
import {cycle} from '../replay/hidpi/qualification/observation';
import {persistScaleCycle} from '../replay/hidpi/turnover';

async function captureCycle(renderer: 'canvas' | 'webgl') {
  test.skip(process.platform !== 'linux' || !process.env.DISPLAY, 'Requires a Linux X11 display');
  test.setTimeout(120_000);
  const out = test.info().outputPath('cycle');
  const inherited = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('HIDPI_')));
  if (renderer === 'webgl') inherited['HIDPI_EXECUTABLE'] = path.resolve('dist/linux-unpacked/hyper');
  await promisify(execFile)('bun', ['test/replay/hidpi/run.ts', out, 'x11', renderer], {
    env: {
      ...inherited,
      HIDPI_FORCE_SCALE: '1',
      HIDPI_SWIFTSHADER: '1',
      HIDPI_FONT: 'DejaVu Sans Mono',
      HIDPI_SCALE_CYCLE: '1'
    }
  });
  return out;
}

test('the packaged zoom audit caps step tolerance at calibrated static noise', async () => {
  const out = await captureCycle('webgl');
  const grid = await inspectGrid(out);
  const request = {terminal: out, platform: 'linux-x11'} as const;
  const original = await inspectCycle(request, grid);
  const file = path.join(out, 'scale-2.json');
  const before = await readFile(file, 'utf8');
  // A step budget as large as the stale difference would reject the control
  // if either the metadata check or pixel audit trusted it in isolation.
  expect(original.stale).toBeGreaterThan(grid.report.tolerance);
  try {
    await writeFile(file, JSON.stringify({...JSON.parse(before), tolerance: original.stale}));
    expect(await inspectCycle(request, grid)).toEqual(original);
  } finally {
    await writeFile(file, before);
  }
});

test('the requested scale cycle persists five observations and rejects a changed selection', async () => {
  const out = await captureCycle('canvas');
  const json = await readFile(path.join(out, 'scale-cycle.json'), 'utf8');
  const evidence = cycle.parse(JSON.parse(json));
  expect(evidence.steps).toHaveLength(5);
  for (const telemetry of [{selection: 'lost'}, {range: undefined}]) {
    const steps = evidence.steps.map((step, index) =>
      index === 2 ? {...step, telemetry: {...step.telemetry, ...telemetry}} : step
    );
    const written = new Map<string, string>();
    await expect(
      persistScaleCycle({...evidence, steps}, async (name, data) => {
        written.set(name, data.toString());
      })
    ).rejects.toThrow('selected sentinel changed');
    expect(JSON.parse(written.get('scale-cycle.json') ?? 'null')).toMatchObject({selectionPreserved: false});
  }
});
