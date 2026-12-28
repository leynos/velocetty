/** @file Validate comparable references and decide whether terminal detail exceeds repeat noise. */
import {z} from 'zod';
import {digest} from './raster';
export const terminalFont = z.object({family: z.string().min(1), size: z.number().positive()});
const referenceSchema = z.object({
  window: z.object({scaleFactor: z.literal(1), zoom: z.number()}),
  pane: z.object({
    font: terminalFont,
    renderer: z.enum(['webgl', 'canvas', 'dom'])
  }),
  cells: z.string(),
  deviations: z.tuple([z.literal(0), z.literal(0)]),
  frames: z.array(z.string()).length(3)
});

export type Comparison = {
  font: z.infer<typeof referenceSchema>['pane']['font'];
  cells: string;
  renderer: string;
  zoom: number;
};

function matchingFont(a: Comparison['font'], b: Comparison['font']) {
  return a.family === b.family && a.size === b.size;
}

function verifyDisplay(info: z.infer<typeof referenceSchema>, trial: Comparison) {
  if (info.pane.renderer !== trial.renderer || info.window.zoom !== trial.zoom)
    throw new Error('Mismatched renderer or browser zoom');
  if (!matchingFont(info.pane.font, trial.font)) throw new Error('Mismatched terminal font');
}

/** Example: verifyReference(report, png, trial) rejects unrelated displays or stale captures. */
export function verifyReference(report: unknown, png: Buffer, trial: Comparison) {
  const info = referenceSchema.parse(report);
  const expected = digest(png);
  if (info.cells !== trial.cells || info.frames.some((hash) => hash !== expected))
    throw new Error('Mismatched cells or capture');
  verifyDisplay(info, trial);
}

/** Example: a change equal to the largest observed deviation is inconclusive. */
export function controlDecision(
  deviations: readonly number[],
  surface: {changed: number; mixed: number; bands: readonly number[]} | null
) {
  if (deviations.length === 0) throw new Error('Missing repeated frame comparisons');
  const tolerance = Math.max(...deviations);
  if (!surface) return {tolerance, control: null};
  const {changed, mixed, bands} = surface;
  // Allow one blank pair of rows, but never let one small overlay decide the result.
  const distributed = bands.filter((count) => count > Math.max(4, tolerance)).length >= 3;
  return {tolerance, control: {changed, rejected: changed > tolerance && mixed > tolerance && distributed}};
}
