/** @file Exercise OSC progress invariants across generated values and update orders. */
import {expect, test} from 'bun:test';
import fc from 'fast-check';
import type {IProgressState} from '@xterm/addon-progress';
import {ProgressDelivery} from '../../lib/progress/progress-adapter';
import {normalizeProgress, sameProgress, summarizeProgress} from '../../lib/progress/progress-state';
import type {ProgressReport} from '@shared/types/progress';
import {fastCheckRunCount} from '../testUtils/fast-check-runs';

const report = fc.oneof(
  fc.integer({min: 0, max: 100}).map((value): ProgressReport => ({kind: 'normal', value})),
  fc.constantFrom<ProgressReport>({kind: 'error'}, {kind: 'paused'}, {kind: 'indeterminate'})
);
const options = {numRuns: fastCheckRunCount()};

test('normal values are bounded and preserved', () => {
  fc.assert(
    fc.property(fc.integer({min: 0, max: 100}), (value) => {
      expect(normalizeProgress({state: 1, value})).toEqual({kind: 'report', report: {kind: 'normal', value}});
    }),
    options
  );
  fc.assert(
    fc.property(
      fc.integer().filter((value) => value < 0 || value > 100),
      (value) => {
        expect(normalizeProgress({state: 1, value}).kind).toBe('ignore');
      }
    ),
    options
  );
  fc.assert(
    fc.property(
      fc.double().filter((value) => !Number.isInteger(value)),
      (value) => {
        expect(normalizeProgress({state: 1, value}).kind).toBe('ignore');
      }
    ),
    options
  );
  expect(normalizeProgress({state: 1, value: Number.NaN}).kind).toBe('ignore');
});

test('tab summaries count reports and obey priority and minimum', () => {
  const panes = fc.array(fc.option(report, {nil: null}), {minLength: 1, maxLength: 12});
  fc.assert(
    fc.property(panes, (panes) => {
      const original = structuredClone(panes);
      const summary = summarizeProgress(panes);
      const live = panes.filter((pane): pane is ProgressReport => pane !== null);
      if (live.length === 0) return expect(summary).toBeNull();
      expect(summary?.paneCount).toBe(panes.length);
      expect(summary?.reportedCount).toBe(live.length);
      const expected = (['error', 'paused', 'indeterminate', 'normal'] as const).find((kind) =>
        live.some((pane) => pane.kind === kind)
      );
      expect(summary?.kind).toBe(expected);
      if (expected === 'normal') {
        const normals = live.filter(
          (pane): pane is Extract<ProgressReport, {kind: 'normal'}> => pane.kind === 'normal'
        );
        expect(summary).toMatchObject({value: Math.min(...normals.map((pane) => pane.value))});
      }
      expect(panes).toEqual(original);
    }),
    options
  );
});

test('delivery publishes the last explicit change and nothing after disposal', () => {
  const update = fc.oneof(
    fc.integer({min: 0, max: 100}).map((value): IProgressState => ({state: 1, value})),
    fc.constant<IProgressState>({state: 0, value: 0})
  );
  fc.assert(
    fc.property(fc.array(update, {minLength: 1, maxLength: 30}), (updates) => {
      const published: (ProgressReport | null)[] = [];
      const delivery = new ProgressDelivery((value) => published.push(value), {
        schedule: () => 1,
        cancel: () => {}
      });
      for (const state of updates) delivery.accept(state);
      delivery.flush();
      const last = updates.at(-1);
      if (!last) throw new Error('Expected a generated progress update');
      expect(published).toEqual([last.state === 0 ? null : {kind: 'normal', value: last.value}]);
      delivery.accept({state: 1, value: 50});
      delivery.dispose();
      delivery.flush();
      expect(published).toHaveLength(1);
    }),
    options
  );
});

test('progress equality is reflexive and symmetric', () => {
  fc.assert(
    fc.property(fc.option(report, {nil: null}), fc.option(report, {nil: null}), (left, right) => {
      expect(sameProgress(left, left)).toBe(true);
      expect(sameProgress(left, right)).toBe(sameProgress(right, left));
    }),
    options
  );
});
