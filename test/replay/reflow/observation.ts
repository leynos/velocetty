/**
 * @file Observe the mounted buffer and PTY log, then evaluate the independent oracle.
 * The injected readers let tests reproduce an absent or late PTY notification.
 */
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {waitForCondition} from '../../e2e/terminal-restore-probe';
import type {Probe} from '../launch';
import {detectRenderer} from '../filmstrip-queries';
import {snapshot} from '../probe';
import {compareReflow, type Checkpoint} from './compare';
import type {FittedGrid} from './splitter';

/** Example: lastPtySize('6 12\n6 9\n') returns the newest complete size. */
export function lastPtySize(log: string) {
  const size = log.trim().split('\n').at(-1);
  if (!size || !/^\d+ \d+$/.test(size)) throw new Error('Missing or malformed PTY size');
  return size;
}

/** Example: readersFor(probe) binds the original pane and its isolated HOME. */
export function readersFor({page, home}: Pick<Probe, 'page' | 'home'>) {
  return {
    notifications: () => readFile(path.join(home, 'resize-notifications'), 'utf8'),
    snapshot: () => snapshot(page),
    renderer: () => detectRenderer(page),
    selection: () => page.evaluate(() => globalThis.__baudProbe.term.getSelection()),
    wait: waitForCondition
  };
}
type PtyLog = {notifications: string; ptySize: string | null};
export type Readers = ReturnType<typeof readersFor>;

/** Example: observe(readers) retains the actual snapshot even when resize delivery times out. */
export async function observe(readers: Readers) {
  const state = await readers.snapshot();
  const expectedPtySize = `${state.rows} ${state.columns}`;
  const log: PtyLog = {notifications: '', ptySize: null};
  let ptyError: string | null = null;
  try {
    await readers.wait(
      async () => {
        log.notifications = await readers.notifications();
        log.ptySize = lastPtySize(log.notifications);
        return log.ptySize === expectedPtySize;
      },
      10_000,
      'PTY size notification did not match the settled terminal'
    );
  } catch (error) {
    ptyError = String(error);
  }
  const renderer = await readers.renderer();
  const selection = await readers.selection();
  return {state: {...state, frames: []}, selection, renderer, expectedPtySize, ...log, ptyError};
}
export type Observation = Awaited<ReturnType<typeof observe>>;
export type Step = Readonly<{
  id: Checkpoint;
  cycle: number;
  expectedWrites: number;
  phase: 'fresh' | 'retained' | 'splitter' | 'released';
  heldFit?: FittedGrid;
  fit?: FittedGrid;
}>;

/** Example: verdict reports PTY drift even when the pane and terminal agree. */
export function verdict(step: Step, sample: Observation, actual: Probe['actual']) {
  const {state, selection, ptySize, renderer, ptyError} = sample;
  const frame = {
    ...state,
    selection,
    cursor: [state.cursor[0] ?? -1, state.cursor[1] ?? -1] as const,
    writeCount: state.writes.length,
    lastPtySize: ptySize ?? ''
  };
  const differences = compareReflow(step.id, frame, step.expectedWrites, step.fit);
  if (step.phase === 'released') {
    if (!step.heldFit || !step.fit) differences.push('missing release geometry');
    else if (step.heldFit.rows !== step.fit.rows) differences.push('row count changed on release');
  }
  if (ptyError) differences.push(ptyError);
  if (renderer !== actual) differences.push(`Renderer changed from ${actual} to ${renderer}`);
  return differences;
}
