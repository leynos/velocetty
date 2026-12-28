/** @file Keep recovery marker submission and delayed failures observable. */
import {expect, test} from 'bun:test';
import {WorkloadStallError} from '../replay/four-pane/continuity';
import {recoverOnStall, recoverBeforeReporting, submitRecoveryMarker} from '../replay/four-pane/recovery';

test('recovery clears the marker row before submitting the return sentinel', async () => {
  const calls: Array<{kind: 'type'; text: string; delay: number} | {kind: 'submit'}> = [];
  await submitRecoveryMarker(
    {
      type: async (text, {delay}) => {
        calls.push({kind: 'type', text, delay});
      },
      submit: async () => {
        calls.push({kind: 'submit'});
      }
    },
    2
  );

  expect(calls).toEqual([{kind: 'type', text: "printf '\\r\\033[2KRETURN-%s-OK\\n' 2", delay: 20}, {kind: 'submit'}]);
});

test('an incomplete sample fails only after shell recovery has completed', async () => {
  const events: string[] = [];
  await expect(
    recoverBeforeReporting([{step: 3, reason: 'dashboard checkpoint incomplete'}], async () => {
      events.push('recovered');
    })
  ).rejects.toThrow('Incomplete sample 3: dashboard checkpoint incomplete');

  expect(events).toEqual(['recovered']);
});

test('successful samples still run shell recovery', async () => {
  const events: string[] = [];
  await recoverBeforeReporting([], async () => {
    events.push('recovered');
  });

  expect(events).toEqual(['recovered']);
});

test('a stalled pane gets a recovery attempt before the original failure propagates', async () => {
  const stall = new WorkloadStallError('dashboard stalled');
  const events: string[] = [];
  await expect(
    recoverOnStall(Promise.reject(stall), async () => {
      events.push('sentinels');
    })
  ).rejects.toBe(stall);
  expect(events).toEqual(['sentinels']);
  const failure = new Error('shell unavailable');
  await expect(
    recoverOnStall(Promise.reject(stall), async () => {
      throw failure;
    })
  ).rejects.toMatchObject({
    errors: [stall, failure],
    cause: stall
  });
});
