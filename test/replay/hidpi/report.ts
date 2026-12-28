/** @file Verify the delivered fixture and assemble the report from completed observations. */
import xterm from '../../../node_modules/xterm/package.json';
import type {Configuration} from './launch';
import type {inspectPane, inspectWindow} from './display';
import type {compareText} from './surface';
import {geometry, grid} from './grid';
import {controlDecision, digest} from './raster';

/** Example: verifyDelivery(grid) accepts only the exact synthetic byte sequence. */
export function verifyDelivery(raw: Buffer) {
  if (!raw.equals(grid))
    throw new Error(`Unexpected PTY delivery: received ${raw.length} bytes (${digest(raw)}), expected ${grid.length}`);
}

type Observations = {
  config: Configuration;
  window: Awaited<ReturnType<typeof inspectWindow>>;
  pane: Awaited<ReturnType<typeof inspectPane>>;
  cells: string;
  first: {width: number; height: number};
  hashes: string[];
  deviations: number[];
  textSurface: ReturnType<typeof compareText> | null;
  host: {width: number; height: number; sha256: string} | null;
};

/** Example: buildReport(observations) keeps the unforced run free of a synthetic control. */
export function buildReport({
  config: {backend, renderer, args},
  window,
  pane,
  cells,
  first,
  hashes,
  deviations,
  textSurface,
  host
}: Observations) {
  return {
    requested: {backend, renderer, args},
    workspaceXterm: xterm.version,
    window,
    pane,
    fixture: {geometry, sha256: digest(grid)},
    cells,
    physical: {width: first.width, height: first.height},
    frames: hashes,
    deviations,
    textSurface,
    ...controlDecision(deviations, textSurface?.changed ?? null, textSurface?.mixed),
    host
  };
}
