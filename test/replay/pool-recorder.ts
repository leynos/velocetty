/**
 * @file Retain the first sample at capacity and preserve the primary failure.
 * context-pool.ts supplies live pane reads from pool-probe.ts and the writer from
 * pool-evidence.ts. pool-launch.ts reuses the failure format for startup errors.
 * Use replay-profile.ts to report secondary errors without hiding the failed check.
 */
import type {waitForCondition} from '../testUtils/wait-for-condition';
import type {Observation, PoolWriter, PoolReport} from './pool-evidence';
import type {PaneState} from './pool-probe';
import {afterFailure} from './replay-profile';

export type Checkpoint = {name: string; mounted?: PaneState[]; panes: PaneState[]; webgl: number; picture: string};

export type Recorder = (name: string, mounted?: PaneState[]) => Promise<Checkpoint>;
type Source = {
  read: () => Promise<PaneState[]>;
  wait: typeof waitForCondition;
  actual: string;
  cap: number;
  capacityMs: number;
};

/** For example, retain the first context-lost sample even while the slot is empty. */
export async function waitForCapacityPanes({read, wait, actual, cap, capacityMs}: Source, name: string) {
  let state = await read();
  if (actual !== 'webgl' || name === 'context-lost') return state;
  // Visibility updates precede renderer retries. Keep the exact first sample
  // that reaches capacity, rejecting excess ownership even during the wait.
  const ready = () => {
    const slots = state.filter((pane) => pane.backend === 'webgl').length;
    const visible = state.filter((pane) => pane.visible).length;
    return slots >= Math.min(visible, cap);
  };
  if (!ready())
    await wait(
      async () => {
        state = await read();
        return ready();
      },
      capacityMs,
      `WebGL capacity did not recover at ${name}`
    );
  return state;
}

/** For example, capture('final') returns the observed panes and writes final.png. */
export function createRecorder(source: Source, writer: Pick<PoolWriter, 'screenshot'>): Recorder {
  return async (name, mounted) => {
    const panes = await waitForCapacityPanes(source, name);
    const picture = `${name}.png`;
    const webgl = panes.filter((pane) => pane.backend === 'webgl').length;
    await writer.screenshot(picture);
    return {name, mounted, panes, webgl, picture};
  };
}

/** For example, preserve a renderer crash separately from a successful read of zero panes. */
export async function observeFailure(read: Source['read']): Promise<Observation> {
  try {
    return {observed: await read()};
  } catch (error) {
    return {observed: null, observationError: String(error)};
  }
}

/** For example, a failed check still preserves its JSON if the renderer can no longer take screenshots. */
export async function saveOutcome(writer: PoolWriter, report: PoolReport, failure?: Observation & {error: unknown}) {
  if (!failure) {
    const {negativeControls} = report;
    if (!negativeControls) throw new Error('Missing negative controls');
    return writer.json('report.json', {...report, negativeControls});
  }
  let failureScreenshotError: string | undefined;
  try {
    await writer.screenshot('failure.png');
  } catch (error) {
    failureScreenshotError = String(error);
  }
  const outcome = {
    ...report,
    ...failure,
    error: String(failure.error)
  };
  if (failureScreenshotError) {
    await writer.json('failure.json', {...outcome, failureScreenshotError});
    return;
  }
  await writer.json('failure.json', outcome);
}

type Scenario = {
  writer: PoolWriter;
  run: () => Promise<void>;
  read: Source['read'];
  report: () => PoolReport;
};

/** For example, propagate a lost selection even when the disk fills while saving failure.json. */
export async function runWithEvidence({writer, run, read, report}: Scenario) {
  try {
    await run();
    await saveOutcome(writer, report());
  } catch (error) {
    await afterFailure('write report', async () => {
      const observation = await observeFailure(read);
      await saveOutcome(writer, report(), {...observation, error});
    });
    throw error;
  }
}
