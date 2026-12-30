/** @file Assemble snapshot, pixel and byte differences before any evidence is written. */
import {createHash} from 'node:crypto';
import {attributeDifferences} from './attributes';
import {compareCheckpoint, observedFrame, type Snapshot} from './checkpoint';
import {geometry, type TraceStep} from './oracle';
import {PictureError, type VisualRows} from './pixels';

type ObservedState = Snapshot & Readonly<{columns: number; rows: number; writes: readonly {data: string}[]}>;
type Visual = Readonly<{picture: string; guards: Record<number, string>; metrics: VisualRows}>;
type Picture = Readonly<{visual: Visual; png: Buffer}>;
type Reading = Readonly<{
  state: ObservedState | null;
  visual: Visual | null;
  png?: Buffer;
  delivered: Buffer;
  errors?: string[];
}>;

/** Example: keep a blank PNG and the terminal state when row measurement fails. */
export async function observeCheckpoint(
  delivered: Buffer,
  snapshot: () => Promise<ObservedState>,
  picture: () => Promise<Picture>
): Promise<Reading> {
  const errors: string[] = [];
  // Keep the established sampling order, but never let one reader suppress the other.
  let state: ObservedState | null = null;
  try {
    state = await snapshot();
  } catch (error) {
    errors.push(`Terminal snapshot: ${String(error)}`);
  }
  try {
    const image = await picture();
    return {state, delivered, ...image, errors};
  } catch (error) {
    errors.push(`Picture: ${String(error)}`);
    const png = error instanceof PictureError ? error.png : undefined;
    return {state, delivered, visual: null, png, errors};
  }
}

function terminalReading(state: ObservedState, delivered: Buffer) {
  const observedBytes = Buffer.from(state.writes.map((sample) => sample.data).join(''));
  return {actual: observedFrame(state), columns: state.columns, rows: state.rows, observedBytes, delivered};
}

/** Example: a stale guard or changed attribute fails even when the visible text matches. */
export function verdict(
  step: TraceStep,
  {state, visual, delivered, errors = []}: Reading,
  guardBaseline: Record<number, string>
) {
  const terminal = state ? terminalReading(state, delivered) : null;
  const differences = compareCheckpoint({step, terminal, guards: visual?.guards ?? null, guardBaseline});
  if (state) differences.push(...attributeDifferences(state, step.expected));
  return {
    id: step.id,
    expected: step.expected,
    actual: terminal?.actual ?? null,
    geometry: state ? [state.columns, state.rows] : null,
    firstCells:
      state?.lines.slice(state.scrollback, state.scrollback + geometry.rows).map((line) => line.cells[0]) ?? null,
    delivered: createHash('sha256').update(delivered).digest('hex'),
    visual,
    differences,
    observationErrors: errors.length > 0 ? errors : undefined
  };
}

type Observe = (step: TraceStep, metrics?: VisualRows) => Promise<Reading>;
type Capture = {checkpoint: ReturnType<typeof verdict>; png?: Buffer};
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
      if (checkpoint.observationErrors)
        return {captures, error: new Error(`${step.id}: ${checkpoint.observationErrors.join('; ')}`)};
      if (checkpoint.differences.length > 0) break;
      if (!reading.visual) throw new Error(`${step.id}: missing visual measurement`);
      metrics = reading.visual.metrics;
      if (step.baseline) guards = reading.visual.guards;
    }
    return {captures};
  } catch (error) {
    return {captures, error};
  }
}
