/** @file Assemble snapshot, pixel and byte differences before any evidence is written. */
import {createHash} from 'node:crypto';
import {attributeDifferences, compareCheckpoint, observedFrame, type Snapshot} from './checkpoint';
import {geometry, type TraceStep} from './oracle';
import type {VisualRows} from './pixels';

type ObservedState = Snapshot & Readonly<{columns: number; rows: number; writes: readonly {data: string}[]}>;
type Visual = Readonly<{picture: string; guards: Record<number, string>; metrics: VisualRows}>;
export type Reading = Readonly<{state: ObservedState; visual: Visual; png: Buffer; delivered: Buffer}>;

/** Example: a stale guard or changed attribute fails even when the visible text matches. */
export function verdict(step: TraceStep, {state, visual, delivered}: Reading, guardBaseline: Record<number, string>) {
  const observedBytes = Buffer.from(state.writes.map((sample) => sample.data).join(''));
  const actual = observedFrame(state);
  const differences = compareCheckpoint({
    step,
    actual,
    columns: state.columns,
    rows: state.rows,
    observedBytes,
    delivered,
    guards: visual.guards,
    guardBaseline
  });
  differences.push(...attributeDifferences(state, step.expected));
  return {
    id: step.id,
    expected: step.expected,
    actual,
    geometry: [state.columns, state.rows],
    firstCells: state.lines.slice(state.scrollback, state.scrollback + geometry.rows).map((line) => line.cells[0]),
    delivered: createHash('sha256').update(delivered).digest('hex'),
    visual,
    differences
  };
}

type Observe = (step: TraceStep, metrics?: VisualRows) => Promise<Reading>;
type Capture = {checkpoint: ReturnType<typeof verdict>; png: Buffer};
export type Cycle = {captures: Capture[]; error?: unknown};

/** Example: return the first mismatched checkpoint and all earlier images for the report writer. */
export async function replay(steps: readonly TraceStep[], observe: Observe): Promise<Cycle> {
  const captures: Capture[] = [];
  let guards: Record<number, string> = {};
  let metrics: VisualRows | undefined;
  try {
    for (const step of steps) {
      const reading = await observe(step, metrics);
      const checkpoint = verdict(step, reading, guards);
      captures.push({checkpoint, png: reading.png});
      if (checkpoint.differences.length > 0) break;
      metrics = reading.visual.metrics;
      if (step.baseline) guards = reading.visual.guards;
    }
    return {captures};
  } catch (error) {
    return {captures, error};
  }
}
