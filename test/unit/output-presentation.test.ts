/** @file Verifies pure presentation eligibility queries without DOM side effects. */
import {expect, test} from 'bun:test';
import {OutputPresentation} from '../../lib/utils/output-presentation';
import {OutputRestoreBarrier, type RestoreReportEvent} from '../../lib/utils/output-restore-barrier';
import {createOutputSurface, type OutputSurface} from '../../lib/utils/output-surface';

const noop = () => {};

test('canReveal queries eligibility without arming a render or changing presentation state', () => {
  const reports: RestoreReportEvent[] = [];
  const barrier = new OutputRestoreBarrier();
  const visibility: boolean[] = [];
  let listenerCount = 0;
  let refreshCount = 0;
  let now = 0;
  const surface: OutputSurface = {
    setVisible: (visible) => visibility.push(visible),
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
  presentation.attach(surface);
  presentation.updateVisibility(false, 0, 0, noop);
  now = 10;
  let token = 0;
  presentation.updateVisibility(true, 0, 0, (value) => {
    token = value;
  });
  presentation.acceptBarrier(token, 5, 0);

  expect(visibility).toEqual([true, false, false]);
  const generationBeforeQuery = barrier.snapshot();
  const reportCountBeforeQuery = reports.length;
  expect(presentation.canReveal(4)).toBe(false);
  expect(presentation.canReveal(5)).toBe(true);
  expect(barrier.isWaiting).toBe(true);
  expect(barrier.snapshot()).toEqual(generationBeforeQuery);
  expect(visibility).toEqual([true, false, false]);
  expect(listenerCount).toBe(0);
  expect(refreshCount).toBe(0);
  expect(reports).toHaveLength(reportCountBeforeQuery);
});

test('the surface subscribes before refresh and releases the timer after a fresh render', () => {
  const events: string[] = [];
  let render = noop;
  const presentation = new OutputPresentation(
    new OutputRestoreBarrier(),
    () => () => events.push('cancel'),
    () => 10,
    (event) => events.push(event.kind)
  );
  presentation.attach({
    setVisible: (visible) => events.push(visible ? 'show' : 'hide'),
    onRender(callback) {
      render = callback;
      return {dispose: () => events.push('dispose')};
    },
    refresh() {
      events.push('refresh');
      render();
    }
  });
  presentation.updateVisibility(false, 0, 0, noop);
  presentation.updateVisibility(true, 12, 0, (token) => presentation.acceptBarrier(token, 12, 0));
  expect(events).toEqual(['show', 'hide', 'hide', 'requested', 'barrier']);
  presentation.armFreshRender(12);
  expect(events.slice(5)).toEqual(['refresh', 'cancel', 'dispose', 'show', 'revealed']);
});

test('the mounted surface controls opacity and render subscriptions independently of restore policy', () => {
  // SAFETY: The adapter only uses style.opacity on this element double.
  const element = {style: {opacity: ''}} as HTMLElement;
  let paint = noop;
  const ranges: number[][] = [];
  const terminal = {
    rows: 24,
    write: noop,
    refresh: (start: number, end: number) => ranges.push([start, end]),
    onRender(listener: () => void) {
      paint = listener;
      return {
        dispose() {
          paint = noop;
        }
      };
    }
  };
  const surface = createOutputSurface(terminal, element);
  let frames = 0;
  surface.setVisible(false);
  expect(element.style.opacity).toBe('0');
  const subscription = surface.onRender(() => {
    frames++;
  });
  surface.refresh();
  expect(ranges).toEqual([[0, 23]]);
  paint();
  subscription.dispose();
  paint();
  expect(frames).toBe(1);
  surface.setVisible(true);
  expect(element.style.opacity).toBe('');
});
