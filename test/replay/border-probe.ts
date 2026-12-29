/**
 * @file Open one delayed-wrap probe and hold resize restoration until close.
 * The page handle owns the original method, while Node advances input one
 * checkpoint at a time so failure evidence captures the failing prefix.
 */
import type {Page} from 'playwright';
import type {BorderObservation, BorderRawObservation} from './border-reader';
import {readBorderObservation} from './border-reader';
import type {BorderTrial} from './border-trace';

export type BorderPageProbe = Readonly<{
  step: (input: string) => Promise<BorderRawObservation>;
  close: () => void;
}>;

export type BorderProbe = Readonly<{
  step: (input: string) => Promise<BorderObservation>;
  close: () => Promise<void>;
}>;

export type BorderProbeOpener = (page: Page, trial: BorderTrial) => Promise<BorderProbe>;

/** Example: openBorderProbeInPage(trial) keeps its resize restoration in the returned handle. */
export function openBorderProbeInPage(settings: BorderTrial): BorderPageProbe {
  const {term, writes} = globalThis.__baudProbe;
  const originalResize = term.resize;
  let isClosed = false;

  try {
    originalResize.call(term, settings.cols, settings.rows);
    term.resize = () => {};
    term.reset();
    writes.length = 0;
  } catch (error) {
    term.resize = originalResize;
    throw error;
  }

  return {
    step(input) {
      if (isClosed) throw new Error('Cannot write to a closed delayed-wrap probe');
      return new Promise<BorderRawObservation>((resolve) => {
        term.write(input, () => {
          const buffer = term.buffer.active;
          const viewport = Array.from({length: settings.rows}, (_, index) =>
            buffer.getLine(buffer.baseY + index)?.translateToString(false)
          );
          const scrollback = Array.from({length: buffer.baseY}, (_, index) =>
            buffer.getLine(index)?.translateToString(false)
          );
          resolve({
            cursorX: buffer.cursorX,
            cursorY: buffer.cursorY,
            base: buffer.baseY,
            wrapped: buffer.getLine(buffer.baseY + buffer.cursorY)?.isWrapped,
            wraparoundMode: term.modes.wraparoundMode,
            viewport,
            scrollback,
            region: settings.region
          });
        });
      });
    },
    close() {
      if (isClosed) return;
      isClosed = true;
      term.resize = originalResize;
    }
  };
}

/** Example: openBorderProbe(page, trial) returns a step handle that restores resize on close. */
export async function openBorderProbe(page: Page, trial: BorderTrial): Promise<BorderProbe> {
  const handle = await page.evaluateHandle(openBorderProbeInPage, trial);
  let isClosed = false;

  return {
    step: async (input) => {
      if (isClosed) throw new Error('Cannot write to a closed delayed-wrap probe');
      return readBorderObservation(await handle.evaluate((probe, value) => probe.step(value), input));
    },
    close: async () => {
      if (isClosed) return;
      isClosed = true;
      try {
        await handle.evaluate((probe) => probe.close());
      } finally {
        await handle.dispose();
      }
    }
  };
}
