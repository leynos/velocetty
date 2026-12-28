/**
 * @file Drive delayed-wrap inputs inside the renderer and capture raw checkpoints.
 * The page-owned probe is resolved only at the Playwright boundary; the driver
 * receives its terminal explicitly and the pure reader shapes returned data.
 */
import type {Page} from 'playwright';
import {borderTrace, type BorderTraceStep, type BorderTrial} from './border-trace';
import {readBorderObservation, type BorderObservation, type BorderRawObservation} from './border-reader';

/** Example: resetAndWriteBorderTrace(page, trial, prefix) observes only that failing prefix. */
export async function resetAndWriteBorderTrace(
  page: Page,
  trial: BorderTrial,
  steps: readonly BorderTraceStep[] = borderTrace(trial)
): Promise<BorderObservation[]> {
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
        const viewport = Array.from({length: settings.rows}, (_, index) =>
          buffer.getLine(buffer.baseY + index)?.translateToString(false)
        );
        const scrollback = Array.from({length: buffer.baseY}, (_, index) =>
          buffer.getLine(index)?.translateToString(false)
        );
        return {
          cursorX: buffer.cursorX,
          cursorY: buffer.cursorY,
          base: buffer.baseY,
          wrapped: buffer.getLine(buffer.baseY + buffer.cursorY)?.isWrapped,
          wraparoundMode: terminal.modes.wraparoundMode,
          viewport,
          scrollback,
          region: settings.region
        };
      }
    },
    {steps, settings: trial}
  );
  return raw.map((observation) => readBorderObservation(observation));
}
