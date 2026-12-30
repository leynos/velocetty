/** @file Run a synthetic Linux PTY through real resize, fit, capture and report delivery. */
import {execFile} from 'node:child_process';
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {promisify} from 'node:util';
import {expect, test} from 'playwright/test';
import {digest} from '../replay/hidpi/raster';

async function capture(scale: number, out: string, reference?: string) {
  const inherited = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('HIDPI_')));
  if (reference) inherited['HIDPI_REFERENCE_1X'] = reference;
  await promisify(execFile)('bun', ['test/replay/hidpi/run.ts', out, 'x11', 'canvas'], {
    env: {
      ...inherited,
      HIDPI_FORCE_SCALE: String(scale),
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
  expect(report.pane.renderer).toBe('canvas');
  expect(report.window.scaleFactor).toBe(scale);
  expect(report.pane.dpr).toBeCloseTo(scale * report.window.zoom, 5);
  const physical = {width: 800 * scale, height: 400 * scale};
  expect(report.physical).toEqual(physical);
  // PNG's IHDR stores the width and height immediately after its type.
  for (const png of captures) {
    expect({width: png.readUInt32BE(16), height: png.readUInt32BE(20)}).toEqual(physical);
  }
  return report;
}

test('HiDPI captures retain native detail beyond an enlarged 1× reference', async () => {
  test.skip(process.platform !== 'linux' || !process.env.DISPLAY, 'Requires a Linux X11 display');
  test.setTimeout(180_000);
  const reference = test.info().outputPath('reference');
  const trial = test.info().outputPath('trial');
  const baseline = await capture(1, reference);
  const doubled = await capture(2, trial, reference);
  expect(doubled.cells).toBe(baseline.cells);
  expect(doubled.control?.rejected).toBe(true);
  expect(doubled.control.changed).toBeGreaterThan(doubled.tolerance);
});
