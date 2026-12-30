/** @file Exercise both release checkpoints without a browser, including failed measurements. */
import {expect, test} from 'bun:test';
import {alternateBytes, returnBytes} from '../replay/reflow/oracle';
import type {Step} from '../replay/reflow/observation';
import {splitterCycle} from '../replay/reflow/run';

const held = {rows: 20, columns: 12, paneWidth: 120, paneHeight: 400, cellWidth: 10};

function gestureRecorder() {
  const events: string[] = [];
  const steps: Step[] = [];
  const ports = {
    begin: async () => {
      events.push('grab');
      return {
        move: async (columns: number) => ({...held, columns}),
        release: async () => {
          events.push('release');
        }
      };
    },
    selectPrefix: async () => {},
    write: async (bytes: Uint8Array) => {
      if (bytes === alternateBytes) events.push('enter alternate');
      else if (bytes === returnBytes) events.push('return primary');
      else throw new Error('Unexpected bytes');
      return 1;
    },
    releasedFit: async () => {
      events.push('settle');
      return {...held, paneWidth: 121};
    },
    record: async (step: Step) => {
      events.push(`${step.phase} ${step.id}`);
      steps.push(step);
    }
  };
  return {ports, events, steps};
}

test('sample a new fit after each release before switching buffers or writing again', async () => {
  const {ports, events, steps} = gestureRecorder();
  await splitterCycle(ports, 3);
  expect(events).toEqual([
    'grab',
    'splitter primary-original',
    'splitter primary-narrow',
    'splitter primary-wide',
    'splitter primary-restored',
    'release',
    'settle',
    'released primary-restored',
    'enter alternate',
    'grab',
    'splitter alternate-original',
    'splitter alternate-narrow',
    'splitter alternate-wide',
    'splitter alternate-restored',
    'release',
    'settle',
    'released alternate-restored',
    'return primary',
    'settle',
    'released primary-returned'
  ]);
  const released = steps.filter((step) => step.phase === 'released');
  expect(released.map((step) => step.expectedWrites)).toEqual([3, 4, 5]);
  for (const step of released) {
    expect(step.heldFit).toEqual(held);
    expect(step.fit).toEqual({...held, paneWidth: 121});
  }
});

const releasedFit = async () => {
  throw new Error('unstable geometry');
};

test('a release that never settles stops before writing to the alternate screen', async () => {
  const {ports, events} = gestureRecorder();
  await expect(splitterCycle({...ports, releasedFit}, 3)).rejects.toThrow('unstable geometry');
  expect(events.at(-1)).toBe('release');
  expect(events).not.toContain('enter alternate');
});

test('an alternate release mismatch stops before the primary can mask it', async () => {
  const {ports, events} = gestureRecorder();
  const record = async (step: Step) => {
    if (step.phase === 'released' && step.id === 'alternate-restored') throw new Error('alternate drift');
    await ports.record(step);
  };
  await expect(splitterCycle({...ports, record}, 3)).rejects.toThrow('alternate drift');
  expect(events.slice(-2)).toEqual(['release', 'settle']);
  expect(events).not.toContain('return primary');
});
