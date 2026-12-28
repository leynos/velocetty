/** @file Check that compareTrial rejects one generated checkpoint divergence. */
import {expect, test} from 'bun:test';
import fc from 'fast-check';
import {fastCheckRunCount} from '../testUtils/fast-check-runs';
import {compareTrial} from '../replay/border-comparison';
import type {BorderObservation} from '../replay/border-reader';
import {borderTrace, variations, type BorderTrial} from '../replay/border-trace';

type ScalarField = 'x' | 'y' | 'wrapped' | 'wraparoundMode' | 'base' | 'marker' | 'guards';
type ObservationMutation =
  | Readonly<{kind: 'scalar'; field: ScalarField}>
  | Readonly<{kind: 'viewport-cell'; row: number; column: number}>
  | Readonly<{kind: 'scrollback-cell'; row: number; column: number}>;
type ComparisonCase = Readonly<{trial: BorderTrial; checkpoint: number; mutation: ObservationMutation}>;

const trials = [...variations()];
const scalarFields: readonly ScalarField[] = ['x', 'y', 'wrapped', 'wraparoundMode', 'base', 'marker', 'guards'];

function mutationsFor(trial: BorderTrial, checkpoint: number): fc.Arbitrary<ObservationMutation> {
  const expected = borderTrace(trial)[checkpoint].expected;

  const mutations: fc.Arbitrary<ObservationMutation>[] = [
    fc.constantFrom(...scalarFields).map((field) => ({kind: 'scalar', field})),
    fc
      .tuple(fc.integer({min: 0, max: trial.rows - 1}), fc.integer({min: 0, max: trial.cols - 1}))
      .map(([row, column]) => ({kind: 'viewport-cell', row, column}))
  ];
  if (expected.scrollback.length > 0) {
    mutations.push(
      fc
        .tuple(fc.integer({min: 0, max: expected.scrollback.length - 1}), fc.integer({min: 0, max: trial.cols - 1}))
        .map(([row, column]) => ({kind: 'scrollback-cell', row, column}))
    );
  }
  return fc.oneof(...mutations);
}

const comparisonCase: fc.Arbitrary<ComparisonCase> = fc.constantFrom(...trials).chain((trial) => {
  const trace = borderTrace(trial);
  return fc
    .integer({min: 0, max: trace.length - 1})
    .chain((checkpoint) => mutationsFor(trial, checkpoint).map((mutation) => ({trial, checkpoint, mutation})));
});

function changedCell(row: string | undefined, column: number): string {
  if (!row) throw new Error(`Missing generated cell row at column ${column}`);
  const current = row[column];
  const replacement = current === 'Q' ? 'R' : 'Q';
  return `${row.slice(0, column)}${replacement}${row.slice(column + 1)}`;
}

const scalarMutators: Readonly<Record<ScalarField, (current: BorderObservation) => BorderObservation>> = {
  x: (current) => ({...current, x: current.x + 1}),
  y: (current) => ({...current, y: current.y + 1}),
  wrapped: (current) => ({...current, wrapped: !current.wrapped}),
  wraparoundMode: (current) => ({...current, wraparoundMode: !current.wraparoundMode}),
  base: (current) => ({...current, base: current.base + 1}),
  marker: (current) => ({...current, marker: current.marker + 1}),
  guards: (current) => ({
    ...current,
    guards: current.guards.length > 0 ? [`${current.guards[0] ?? ''}Q`, ...current.guards.slice(1)] : ['Q']
  })
};

function mutateScalar(current: BorderObservation, field: ScalarField): BorderObservation {
  return scalarMutators[field](current);
}

function mutateObservation(current: BorderObservation, mutation: ObservationMutation): BorderObservation {
  switch (mutation.kind) {
    case 'scalar': {
      return mutateScalar(current, mutation.field);
    }
    case 'viewport-cell': {
      const viewport = [...current.viewport];
      viewport[mutation.row] = changedCell(viewport[mutation.row], mutation.column);
      return {...current, viewport};
    }
    case 'scrollback-cell': {
      const scrollback = [...current.scrollback];
      scrollback[mutation.row] = changedCell(scrollback[mutation.row], mutation.column);
      return {...current, scrollback};
    }
  }
}

test('identical observations pass and one generated field or cell divergence fails', () => {
  fc.assert(
    fc.property(comparisonCase, ({trial, checkpoint, mutation}) => {
      const trace = borderTrace(trial);
      const observed: BorderObservation[] = trace.map(({expected}) => expected);
      expect(compareTrial(trace, observed).passed).toBe(true);

      const current = observed[checkpoint];
      const changed = [...observed];
      changed[checkpoint] = mutateObservation(current, mutation);
      const comparison = compareTrial(trace, changed);
      expect(comparison.passed).toBe(false);
      if (!comparison.passed) {
        expect(comparison.checkpoint).toBe(checkpoint);
        expect(comparison.error).toBeInstanceOf(Error);
      }
    }),
    {numRuns: fastCheckRunCount(), seed: 3_440_408}
  );
});
