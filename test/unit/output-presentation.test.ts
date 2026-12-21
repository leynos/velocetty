/** @file Verifies pure presentation eligibility queries without DOM side effects. */
import {expect, test} from 'bun:test';
import {OutputPresentation} from '../../lib/utils/output-presentation';
import {OutputRestoreBarrier, type RestoreReportEvent} from '../../lib/utils/output-restore-barrier';
import type {OutputTerminal} from '../../lib/utils/terminal-output';

const noop = () => {};

test('canReveal queries eligibility without arming a render or changing presentation state', () => {
  const reports: RestoreReportEvent[] = [];
  const barrier = new OutputRestoreBarrier();
  // SAFETY: The presentation adapter only reads and writes this double's opacity.
  const element = {style: {opacity: ''}} as HTMLElement;
  let listenerCount = 0;
  let refreshCount = 0;
  let now = 0;
  const terminal: OutputTerminal = {
    rows: 24,
    write: noop,
    refresh() {
      refreshCount++;
    },
    onRender() {
      listenerCount++;
      return {dispose: noop};
    }
  };
  const presentation = new OutputPresentation(
    barrier,
    () => noop,
    () => now,
    (event) => reports.push(event)
  );
  presentation.attach(terminal, element);
  presentation.updateVisibility(false, 0, 0, noop);
  now = 10;
  let token = 0;
  presentation.updateVisibility(true, 0, 0, (value) => {
    token = value;
  });
  presentation.acceptBarrier(token, 5, 0);

  const opacityBeforeQuery = element.style.opacity;
  const generationBeforeQuery = barrier.snapshot();
  const reportCountBeforeQuery = reports.length;
  expect(presentation.canReveal(4)).toBe(false);
  expect(presentation.canReveal(5)).toBe(true);
  expect(barrier.isWaiting).toBe(true);
  expect(barrier.snapshot()).toEqual(generationBeforeQuery);
  expect(element.style.opacity).toBe(opacityBeforeQuery);
  expect(listenerCount).toBe(0);
  expect(refreshCount).toBe(0);
  expect(reports).toHaveLength(reportCountBeforeQuery);
});
