/** @file Exercise the real xterm and image add-on parser behind a child timeout. */
import {expect, test} from 'bun:test';
import {spawnSync} from 'node:child_process';
import path from 'node:path';
import type {SixelDiagnostic} from '../../lib/utils/sixel-handler-adapter';

type ParserObservation = Readonly<{
  loadStatus: string;
  beforeInvalid: {x: number; y: number};
  afterInvalid: {x: number; y: number};
  afterText: {x: number; y: number};
  paintsAfterInvalid: number;
  paintsAfterNormal: number;
  diagnostics: ReadonlyArray<SixelDiagnostic>;
}>;

// Keep the original empty raster as well as a case rejected on height alone.
for (const [mode, width, height, axisLimit] of [
  ['production', 0, 33, 4096],
  ['reduced', 0, 33, 8],
  ['production-over-limit', 0, 4097, 4096],
  ['height-only', 1, 4097, 4096]
] as const) {
  test(`a bounded Sixel keeps images available (${mode})`, () => {
    const probePath = path.resolve(import.meta.dir, '../testUtils/sixel-real-parser-probe.ts');
    const child = spawnSync(process.execPath, [probePath, mode], {
      cwd: process.cwd(),
      encoding: 'utf8',
      maxBuffer: 4096,
      timeout: 5000
    });

    expect(child.error).toBeUndefined();
    expect(child.status).toBe(0);
    // SAFETY: The child probe serializes this exact object before it exits.
    const observation = JSON.parse(child.stdout.trim()) as ParserObservation;

    expect(observation.loadStatus).toBe('loaded');
    expect(observation.afterInvalid).toEqual(observation.beforeInvalid);
    expect(observation.afterText).toEqual({x: observation.beforeInvalid.x + 1, y: observation.beforeInvalid.y});
    expect(observation.paintsAfterInvalid).toBe(1);
    expect(observation.paintsAfterNormal).toBe(2);
    expect(observation.diagnostics).toEqual([
      {
        category: 'empty-or-oversized-raster',
        axisLimit,
        width,
        height,
        widthRejected: width === 0,
        heightRejected: height > axisLimit,
        pixelBudgetRejected: false
      }
    ]);
  });
}
