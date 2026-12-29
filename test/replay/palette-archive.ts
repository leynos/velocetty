/** @file Keep the original eight-value cell format at the boundary of palette reports and sidecars. */
import {z} from 'zod';
import type {Evidence, RestoreSample} from './palette-restore';
import type {PaletteCell, Reading, RawCapture} from './palette-policy';

const flag = z.boolean();
const colour = z.number();
const storedCell = z.tuple([z.string(), colour, colour, flag, flag, flag, flag, flag]);
const cell = z.object({
  chars: z.string(),
  background: colour,
  foreground: colour,
  bold: flag,
  inverse: flag,
  isBgPalette: flag,
  isFgPalette: flag,
  isBgRGB: flag
});

/** Example: decode a previous run's indexed background without changing its on-disk layout. */
export const archivedCell = z.codec(storedCell, cell, {
  decode: ([chars, background, foreground, bold, inverse, isBgPalette, isFgPalette, isBgRGB]): PaletteCell => ({
    chars,
    background,
    foreground,
    bold,
    inverse,
    isBgPalette,
    isFgPalette,
    isBgRGB
  }),
  encode: (value: PaletteCell): z.infer<typeof storedCell> => [
    value.chars,
    value.background,
    value.foreground,
    value.bold,
    value.inverse,
    value.isBgPalette,
    value.isFgPalette,
    value.isBgRGB
  ]
});

type ArchiveEntry = Evidence | Reading | RestoreSample | (RawCapture['reading'] & {pendingDecode: true});
const archivedCells = z.array(archivedCell);

/** Example: encode cells in nested restoration samples as well as the reference frame. */
export function serializeEvidence(evidence: ArchiveEntry) {
  return JSON.stringify(evidence, (key, value: unknown) =>
    key === 'cells' && Array.isArray(value) ? archivedCells.encode(value) : value
  );
}
