/**
 * @file Drive delayed-wrap inputs inside the renderer and capture raw checkpoints.
 * The page-owned probe is resolved only at the Playwright boundary; the driver
 * receives its terminal explicitly and the pure reader shapes returned data.
 */
import type {Page} from 'playwright';
import {borderTrace, type BorderTrial} from './border-trace';
import {readBorderObservation, type BorderObservation, type BorderRawObservation} from './border-reader';

/** Example: resetAndWriteBorderTrace returns both the margin and action observations for a trial. */
export async function resetAndWriteBorderTrace(page: Page, trial: BorderTrial): Promise<BorderObservation[]> {
  const raw = await page.evaluate(
    async ({steps, settings}) => {
      const {term, writes} = globalThis.__baudProbe;
      let resizeIsSuspended = false;
      return resetAndWriteTrace(term, writes, steps, settings);

      async function resetAndWriteTrace(
        terminal: typeof globalThis.__baudProbe.term,
        writes: typeof globalThis.__baudProbe.writes,
        trace: typeof steps,
        current: typeof settings
      ): Promise<BorderRawObservation[]> {
        terminal.resize(current.cols, current.rows);
        return withResizeSuspended(terminal, async () => {
          terminal.reset();
          writes.length = 0;
          const observations: BorderRawObservation[] = [];
          for (const {input} of trace) {
            await new Promise<void>((resolve) => terminal.write(input, resolve));
            observations.push(readTerminalBuffer(terminal));
          }
          return observations;
        });
      }

      async function withResizeSuspended<T>(
        terminal: typeof globalThis.__baudProbe.term,
        operation: () => Promise<T>
      ): Promise<T> {
        // Refit callbacks can run between parser writes; restore the method even on failure.
        const originalResize = terminal.resize;
        resizeIsSuspended = true;
        terminal.resize = (...dimensions) => {
          if (resizeIsSuspended) return;
          originalResize(...dimensions);
        };
        try {
          return await operation();
        } finally {
          resizeIsSuspended = false;
          terminal.resize = originalResize;
        }
      }

      function readTerminalBuffer(terminal: typeof globalThis.__baudProbe.term): BorderRawObservation {
        const buffer = terminal.buffer.active;
        const lines = Array.from({length: settings.rows}, (_, index) =>
          buffer.getLine(buffer.baseY + index)?.translateToString(true)
        );
        return {
          cursorX: buffer.cursorX,
          cursorY: buffer.cursorY,
          base: buffer.baseY,
          wrapped: buffer.getLine(buffer.baseY + buffer.cursorY)?.isWrapped,
          lines,
          region: settings.region
        };
      }
    },
    {steps: borderTrace(trial), settings: trial}
  );
  return raw.map((observation) => readBorderObservation(observation));
}
