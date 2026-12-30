/** @file Verify the delivered fixture and assemble the report from completed observations. */
import {controlDecision} from './decision';
import type {Configuration} from './launch';
import type {inspectPane, inspectWindow} from './display';
import type {compareText} from './surface';
import {geometry, grid} from './grid';
import {measureScale} from './scale';
import {digest} from './raster';

/** Example: verifyDelivery(grid) accepts only the exact synthetic byte sequence. */
export function verifyDelivery(raw: Buffer) {
  if (!raw.equals(grid))
    throw new Error(`Unexpected PTY delivery: received ${raw.length} bytes (${digest(raw)}), expected ${grid.length}`);
}

type Observations = {
  xtermVersion: string;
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
  xtermVersion,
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
    workspaceXterm: xtermVersion,
    window,
    pane,
    scale: measureScale(pane, pane.grid),
    fixture: {geometry, sha256: digest(grid)},
    cells,
    physical: {width: first.width, height: first.height},
    frames: hashes,
    deviations,
    textSurface,
    ...controlDecision(deviations, textSurface),
    host
  };
}

/** Example: a 2× trial must distinguish the native raster from the enlarged 1× control. */
export function assertControlRejected(
  report: Pick<ReturnType<typeof buildReport>, 'control'>,
  reference: Configuration['reference']
) {
  if (reference && !report.control) throw new Error('Missing enlargement control for the reference trial');
  if (report.control && !report.control.rejected) throw new Error('The raster oracle accepted a bitmap enlargement');
}
