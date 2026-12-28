/**
 * @file Reset a browser probe or inject a deliberate cell fault.
 * Replay runs use these commands to isolate trials and prove that measured
 * corruption is detected; `probe.ts` re-exports them beside probe queries.
 */
import type {Page} from 'playwright';
import {withProbe} from './probe-handle';

/** Example: resetProbe(page) starts a new independent trace. */
export function resetProbe(page: Page) {
  return withProbe(page, (probe) => {
    probe.term.reset();
    probe.writes.length = 0;
    probe.frames.length = 0;
  });
}

/** Example: corruptCell(page) deliberately overwrites the first cell after measurement. */
export function corruptCell(page: Page) {
  return withProbe(page, ({inject}) => new Promise<void>((resolve) => inject('\x1B[H!', resolve)));
}
