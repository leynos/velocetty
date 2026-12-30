/** @file Exercise the opt-in scale cycle and its rejection of changed selections. */
import {execFile} from 'node:child_process';
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {promisify} from 'node:util';
import {expect, test} from 'playwright/test';

import {cycle} from '../replay/hidpi/qualification/observation';
import {persistScaleCycle} from '../replay/hidpi/turnover';

test('the requested scale cycle persists five observations and rejects a changed selection', async () => {
  test.skip(process.platform !== 'linux' || !process.env.DISPLAY, 'Requires a Linux X11 display');
  test.setTimeout(120_000);
  const out = test.info().outputPath('cycle');
  await promisify(execFile)('bun', ['test/replay/hidpi/run.ts', out, 'x11', 'canvas'], {
    env: {
      ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('HIDPI_'))),
      HIDPI_FORCE_SCALE: '1',
      HIDPI_SWIFTSHADER: '1',
      HIDPI_FONT: 'DejaVu Sans Mono',
      HIDPI_SCALE_CYCLE: '1'
    }
  });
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
