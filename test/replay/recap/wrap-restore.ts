/** @file Clear the measured display only after capture ends and check that wrapping works again. */
import type {Driver} from './measure';

/** Clears the screen. Example: overflowing the last column must start a wrapped second row with '!'. */
export async function clearScreenAndCheckWrap({
  term
}: Pick<Driver, 'term'>): Promise<{cleared: true; wrapped: boolean}> {
  await new Promise<void>((resolve) => term.write(`\x1B[2J\x1B[H${'x'.repeat(term.cols)}!`, resolve));
  const row = term.buffer.active.getLine(1);
  return {cleared: true, wrapped: row?.isWrapped === true && row.translateToString(true) === '!'};
}
