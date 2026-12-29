/** @file Run a synthetic Linux PTY through real resize, fit, capture and report delivery. */
import {execFile} from 'node:child_process';
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {promisify} from 'node:util';
import {expect, test} from 'playwright/test';
import {digest} from '../replay/hidpi/raster';

test('HiDPI capture settles after fit and writes the three reported frames', async () => {
  test.skip(process.platform !== 'linux' || !process.env.DISPLAY, 'Requires a Linux X11 display');
  test.setTimeout(90_000);
  const out = test.info().outputPath('trial');
  await promisify(execFile)('bun', ['test/replay/hidpi/run.ts', out, 'x11', 'dom'], {
    env: {
      ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('HIDPI_'))),
      HIDPI_E2E: '1',
      HIDPI_FORCE_SCALE: '1',
      HIDPI_SWIFTSHADER: '1',
      HIDPI_FONT: 'DejaVu Sans Mono'
    }
  });
  const read = (file: string) => readFile(path.join(out, file));
  const [reportBytes, stateBytes] = await Promise.all([read('report.json'), read('cells.json')]);
  const report = JSON.parse(reportBytes.toString());
  const state = JSON.parse(stateBytes.toString());
  expect(state.columns).toBe(report.fixture.geometry.columns);
  expect(state.rows).toBe(report.fixture.geometry.rows);
  const captures = await Promise.all([0, 1, 2].map((index) => read(`app-${index}.png`)));
  expect(captures.map((capture) => digest(capture))).toEqual(report.frames);
  expect(report.pane.renderer).toBe('dom');
  expect(report.physical).toEqual({width: 800, height: 400});
});
