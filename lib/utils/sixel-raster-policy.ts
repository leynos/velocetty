/**
 * @file Define the allocation and dimension policy used before Sixel finalization.
 *
 * This module is independent of xterm and the image add-on so the numeric
 * bounds can be checked without importing renderer adapters.
 */

export type SixelLimits = Readonly<{
  axis: number;
  pixels: number;
}>;

export const DEFAULT_SIXEL_LIMITS: SixelLimits = Object.freeze({
  axis: 4096,
  pixels: 16_777_216
});

export type SixelRasterDecision =
  | Readonly<{status: 'accepted'}>
  | Readonly<{
      status: 'rejected';
      widthRejected: boolean;
      heightRejected: boolean;
      pixelBudgetRejected: boolean;
    }>;

function isValidAxis(length: number, limit: number): boolean {
  return Number.isInteger(length) && length > 0 && length <= limit;
}

/** Decide whether a decoded raster can reach the add-on's synchronous finalizer.
 *
 * @param width - Decoded pixel width.
 * @param height - Decoded pixel height.
 * @param limits - Per-axis and total-pixel bounds.
 * @returns An accepted result or bounded rejection flags.
 *
 * @example
 * evaluateSixelRaster(32, 30); // {status: 'accepted'}
 * evaluateSixelRaster(0, 30); // widthRejected is true
 */
export function evaluateSixelRaster(
  width: number,
  height: number,
  limits: SixelLimits = DEFAULT_SIXEL_LIMITS
): SixelRasterDecision {
  const widthRejected = !isValidAxis(width, limits.axis);
  const heightRejected = !isValidAxis(height, limits.axis);
  if (widthRejected || heightRejected) {
    return {status: 'rejected', widthRejected, heightRejected, pixelBudgetRejected: false};
  }

  if (width * height > limits.pixels) {
    return {status: 'rejected', widthRejected, heightRejected, pixelBudgetRejected: true};
  }

  return {status: 'accepted'};
}
