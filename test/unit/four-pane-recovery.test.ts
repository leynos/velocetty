/** @file Keep recovery marker submission and delayed failures observable. */
import {expect, test} from 'bun:test';
import {
  runWithTeardown,
  measureAndDispose,
  recoverOnFailure,
  recoverBeforeReporting,
  submitRecoveryMarker
} from '../replay/four-pane/recovery';
import {persistTransitionFailure, validateRecordedTransition} from '../replay/four-pane/sample-evidence';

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

test('a non-stall transition failure gets a recovery attempt before it propagates', async () => {
  const failure = new Error('divider did not move');
  const events: string[] = [];
  await expect(
    recoverOnFailure(Promise.reject(failure), async () => {
      events.push('sentinels');
    })
  ).rejects.toBe(failure);
  expect(events).toEqual(['sentinels']);
  const recoveryFailure = new Error('shell unavailable');
  await expect(
    recoverOnFailure(Promise.reject(failure), async () => {
      throw recoveryFailure;
    })
  ).rejects.toMatchObject({
    errors: [failure, recoveryFailure],
    cause: failure
  });
});

test('a failed transition is persisted before recovery can run', async () => {
  const events: unknown[] = [];
  const failure = new Error('minimize failed');
  const measurement = persistTransitionFailure(
    {writeSample: async (sample) => void events.push(sample)},
    {step: 6, elapsed: 61_250, error: failure}
  ).then(() => {
    throw failure;
  });

  await expect(
    recoverOnFailure(measurement, async () => {
      events.push('recovered');
    })
  ).rejects.toBe(failure);

  expect(events).toEqual([
    {
      recordType: 'transition-failure',
      step: 6,
      elapsed: 61_250,
      error: {name: 'Error', message: 'minimize failed'}
    },
    'recovered'
  ]);
});

for (const minimized of [true, false]) {
  test(`preserve invalid transition readings when minimized is ${minimized}`, async () => {
    const events: unknown[] = [];
    const transition = {minimized, divider: {before: '40%', after: '40%'}};
    const input = {step: 6, elapsed: 61_250, transition};
    const message = minimized ? 'Divider did not move' : 'Minimization failed';
    await expect(
      validateRecordedTransition({writeSample: async (sample) => void events.push(sample)}, input)
    ).rejects.toThrow(message);
    expect(events).toEqual([{recordType: 'transition-failure', ...input, error: {name: 'Error', message}}]);
  });
}

test('a missing pane during disposal cannot replace the original measurement error', async () => {
  const first = new Error('sample failed');
  const second = new Error('pane gone');
  const result = measureAndDispose(
    async () => {
      throw first;
    },
    async () => {
      throw second;
    }
  );
  await expect(result).rejects.toMatchObject({cause: first, errors: [first, second]});
});

test('failed pane sampling records a diagnostic and preserves the measurement error', async () => {
  const {recordRunFailure} = await import('../replay/four-pane/run');
  const events: object[] = [];
  const original = new Error('lost frame');
  const result = recoverOnFailure(Promise.reject(original), () =>
    recordRunFailure(() => Promise.reject(new Error('page closed')), {recordEvent: (event) => events.push(event)})
  );
  await expect(result).rejects.toBe(original);
  expect(events).toEqual([{failure: null, samplingError: 'page closed'}]);
});

test('run, close and profile failures still allow the event write and preserve all errors', async () => {
  const errors = ['measure', 'close', 'profile', 'events'].map((name) => new Error(name));
  const fail = (index: number) => async () => {
    throw errors[index];
  };
  const result = await runWithTeardown(fail(0), [fail(1), fail(2), fail(3)]).catch((error: unknown) => error);
  expect(result).toBeInstanceOf(AggregateError);
  if (!(result instanceof AggregateError)) throw new Error('Missing teardown errors');
  expect(result.cause).toBe(errors[0]);
  expect(result.errors).toEqual(errors);
});

test('a single teardown failure retains its identity after a successful run', async () => {
  const failure = new Error('close failed');
  const result = runWithTeardown(async () => {}, [
    async () => {
      throw failure;
    }
  ]);
  await expect(result).rejects.toBe(failure);
});
