/**
 * @file Run visible fault controls and assemble the retained replay report.
 * The visible pass calls these helpers after checkpoint and environment
 * capture; report construction stays in `run-evidence.ts`.
 */
import {writeFinalNegativeControls} from './fault-controls';
import {buildVisibleReport} from './run-evidence';
import type {Pass} from './replay-passes';
import type {Session} from './replay-passes';
import type {captureAndVerifyVisiblePass} from './replay-checkpoints';
import type {VisiblePorts} from './visible-ports';

export function runVisibleControls({page, visible}: Session) {
  return writeFinalNegativeControls({
    snapshot: () => visible.reader.snapshot(page),
    picture: () => visible.reader.picture(page),
    corruptCell: () => visible.faults.corruptCell(page),
    paint: () => visible.commands.paint(page)
  });
}

/** Example: finishVisible(pass, report, fonts, controls) saves the report before notifying observers. */
export async function finishVisible(
  {evidence, onVisible}: Pass,
  report: Awaited<ReturnType<typeof captureAndVerifyVisiblePass>>,
  fonts: Awaited<ReturnType<VisiblePorts['commands']['fonts']>>,
  controls: Awaited<ReturnType<typeof runVisibleControls>>
) {
  await evidence.visibleReport(buildVisibleReport(report, fonts, controls));
  onVisible(report.samples);
}
