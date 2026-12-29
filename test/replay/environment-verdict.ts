/**
 * @file Validate measured display and font metadata against the replay reference.
 * This gate rejects incompatible visual inputs before baseline comparisons can
 * be trusted; `replay-environment.ts` calls it after collecting measurements.
 */
import {z} from 'zod';

const sampleFont = z.object({postScriptName: z.literal('BitstreamVeraSans-Roman'), glyphCount: z.literal(15)});
export const referenceVisualEnvironment = z.object({
  display: z.object({width: z.literal(640), height: z.literal(480), scaleFactor: z.literal(1)}),
  viewport: z.tuple([z.literal(540), z.literal(380)]),
  angle: z.literal('swiftshader'),
  scale: z.number().refine((scale) => Math.abs(scale - 1.2) <= 0.0001),
  fonts: z.tuple([sampleFont])
});

/** Example: mismatched fallback glyphs invalidate comparison before the first byte is replayed. */
export function verifyVisualEnvironment(environment: unknown, reference: z.ZodType = referenceVisualEnvironment) {
  const checked = reference.safeParse(environment);
  if (!checked.success) throw new Error('Unexpected replay environment', {cause: checked.error});
}
