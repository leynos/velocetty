/**
 * @file Drive delayed-wrap inputs one checkpoint at a time and capture raw buffers.
 * The runner compares each returned observation before asking the probe to write
 * the next input, so a failure capture still shows the failing checkpoint.
 */
import type {Page} from 'playwright';
import type {BorderTraceStep, BorderTrial} from './border-trace';
import {readBorderObservation, type BorderObservation, type BorderRawObservation} from './border-reader';

type Terminal = typeof globalThis.__baudProbe.term;
type Resize = Terminal['resize'];
type SuspendedResize = Resize & Readonly<{restoreResize: Resize}>;

/** Example: observeBorderStep(page, trial, step, true) resets then captures that step. */
export async function observeBorderStep(
  page: Page,
  trial: BorderTrial,
  step: BorderTraceStep,
  isFirst: boolean
): Promise<BorderObservation> {
  const raw = await page.evaluate(
    ({step, settings, isFirst}) => {
      const {term, writes} = globalThis.__baudProbe;
      const resizeRestoreKey = 'restoreResize';
      if (isFirst) {
        restoreResize(term);
        term.resize(settings.cols, settings.rows);
        suspendResize(term);
        term.reset();
        writes.length = 0;
      } else if (!Object.hasOwn(term.resize, resizeRestoreKey)) {
        throw new Error('Delayed-wrap trace lost its suspended terminal resize');
      }

      return new Promise<BorderRawObservation>((resolve) => {
        term.write(step.input, () => {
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

      function suspendResize(terminal: Terminal): void {
        const suspendedResize: SuspendedResize = Object.assign((_cols: number, _rows: number) => {}, {
          restoreResize: terminal.resize
        });
        terminal.resize = suspendedResize;
      }

      function isResizeSuspended(resize: Resize): resize is SuspendedResize {
        return Object.hasOwn(resize, resizeRestoreKey);
      }

      function restoreResize(terminal: Terminal): void {
        const resize = terminal.resize;
        if (isResizeSuspended(resize)) terminal.resize = resize.restoreResize;
      }
    },
    {step, settings: trial, isFirst}
  );
  return readBorderObservation(raw);
}

/** Example: finishBorderTrace(page) restores the resize method after the final checkpoint. */
export async function finishBorderTrace(page: Page): Promise<void> {
  await page.evaluate(() => {
    const {term} = globalThis.__baudProbe;
    const resizeRestoreKey = 'restoreResize';
    const resize = term.resize;
    if (isResizeSuspended(resize)) term.resize = resize.restoreResize;

    function isResizeSuspended(candidate: Resize): candidate is SuspendedResize {
      return Object.hasOwn(candidate, resizeRestoreKey);
    }
  });
}
