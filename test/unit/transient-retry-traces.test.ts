/** @file Generated retry traces against an independent operation interpreter. */
import {expect, test} from 'bun:test';
import fc from 'fast-check';
import JSON5 from 'json5';

import {
  type ConfigWriteOutcome,
  type ConfigWriterDependencies,
  lastPathSegment,
  writeConfigEdit
} from '../../app/config/config-file-writer';
import {createRenameWithRetry} from '../../app/config/keybindings-rename-retry';
import {createConfigMetrics, type ConfigCounters} from '../../app/config/config-metrics';
import {classifyFileRefusal, decideRetry} from '../../app/config/transient-retry-policy';
import {checkWritePolicy} from '../../app/settings/settings-write-policy';
import {createMemoryConfigFileSystem} from '../testUtils/config-file-port';

const FILE_PATH = '/home/user/.config/Velocetty/config.json5';
type TraceStep = 'OK' | 'EPERM' | 'EACCES' | 'EBUSY' | 'ENOENT' | 'EIO' | 'UNKNOWN';
const traceArbitrary = fc.array(
  fc.constantFrom<TraceStep>('OK', 'EPERM', 'EACCES', 'EBUSY', 'ENOENT', 'EIO', 'UNKNOWN'),
  {
    maxLength: 7
  }
);

/** An oracle that uses raw errno checks, independent of the production policy. */
const interpret = (trace: readonly TraceStep[], maxAttempts: number, gapMs: number, linear: boolean) => {
  const waits: number[] = [];
  const errors: {attempt: number; code: TraceStep; exhausted: boolean}[] = [];
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const code = trace[attempt - 1] ?? 'OK';
    if (code === 'OK') return {attempts: attempt, errors, succeeded: true, waits};
    const transient = ['EPERM', 'EACCES', 'EBUSY'].includes(code);
    const exhausted = !transient || attempt === maxAttempts;
    errors.push({attempt, code, exhausted});
    if (exhausted) return {attempts: attempt, errors, succeeded: false, waits};
    waits.push(linear ? attempt * gapMs : gapMs);
  }
  throw new Error('the bounded trace must terminate');
};

/** The rename reporter compresses missing and unknown refusals to `other`. */
const reportCategory = (code: TraceStep): 'permission' | 'busy' | 'other' => {
  if (code === 'EPERM' || code === 'EACCES') return 'permission';
  if (code === 'EBUSY') return 'busy';
  return 'other';
};

const errorFor = (code: TraceStep): Error =>
  code === 'UNKNOWN' ? new Error('without errno') : Object.assign(new Error(code), {code});

type NamedTrace = {name: string; trace: readonly TraceStep[]};

const configBoundaryTraces: readonly NamedTrace[] = [
  {name: 'immediate success', trace: ['OK']},
  {name: 'success on the last attempt', trace: ['EPERM', 'EBUSY', 'OK']},
  {name: 'failure on the last attempt', trace: ['EACCES', 'EBUSY', 'EPERM']},
  {name: 'missing file refusal', trace: ['ENOENT']},
  {name: 'unknown errno', trace: ['EIO']},
  {name: 'error without errno', trace: ['UNKNOWN']}
];

const renameBoundaryTraces: readonly NamedTrace[] = [
  {name: 'immediate success', trace: ['OK']},
  {name: 'success on the last attempt', trace: ['EPERM', 'EACCES', 'EBUSY', 'EPERM', 'OK']},
  {name: 'failure on the last attempt', trace: ['EPERM', 'EACCES', 'EBUSY', 'EPERM', 'EBUSY']},
  {name: 'missing errno', trace: ['ENOENT']},
  {name: 'unknown errno', trace: ['EIO']},
  {name: 'error without errno', trace: ['UNKNOWN']}
];

const isTransientCode = (code: TraceStep) => ['EPERM', 'EACCES', 'EBUSY'].includes(code);

const expectedConfigLog = ({attempt, code, exhausted}: ReturnType<typeof interpret>['errors'][number]) => {
  if (code === 'ENOENT') return null;
  if (isTransientCode(code) && !exhausted) return `config writer retry attempt=${attempt} code=${code}`;
  const description = code === 'UNKNOWN' ? {name: 'Error'} : {code, name: 'Error'};
  return `config writer failed: ${JSON.stringify(description)}`;
};

const expectedConfigLogs = (expected: ReturnType<typeof interpret>) =>
  expected.errors.flatMap((event) => {
    const log = expectedConfigLog(event);
    return log === null ? [] : [log];
  });

const expectedConfigCounters = (retries: number): ConfigCounters => ({
  attempts: 0,
  applies: 0,
  parseFailures: 0,
  readFailures: 0,
  fallbacks: 0,
  importFailures: 0,
  retries: 0,
  writeFailures: 0,
  watcherFailures: 0,
  settingsApplies: 0,
  settingsRejections: 0,
  settingsFailures: 0,
  settingsWriteRetries: retries,
  settingsDurabilityUnconfirmed: 0
});

const retryAfterBudgetMutant = (refusal: 'permission' | 'busy', attempt: number) => ({
  kind: 'retry' as const,
  nextAttempt: attempt + 1,
  waitMs: refusal === 'busy' ? 40 : 50
});

const expectedConfigOutcome = (expected: ReturnType<typeof interpret>) => {
  const refusal = expected.errors.at(-1)?.code === 'ENOENT' ? 'config-file-missing' : 'io-error';
  return expected.succeeded ? {kind: 'written', revision: 1} : {kind: 'refused', reason: refusal};
};

type ConfigTraceRun = {
  outcome: ConfigWriteOutcome;
  operations: number;
  port: ReturnType<typeof createMemoryConfigFileSystem>;
  waits: number[];
  logs: string[];
  metrics: ReturnType<typeof createConfigMetrics>;
  revision: () => number;
};

type BackoffProbe = {
  readonly wait: () => Promise<void>;
  readonly attempted: () => void;
};

const runConfigTrace = async (trace: readonly TraceStep[], probe?: BackoffProbe): Promise<ConfigTraceRun> => {
  const port = createMemoryConfigFileSystem();
  port.setFile(FILE_PATH, '{config: {fontSize: 14}}');
  const waits: number[] = [];
  const logs: string[] = [];
  const metrics = createConfigMetrics();
  let operations = 0;
  let revision = 0;
  const fileSystem = {
    ...port,
    rename: (from: Parameters<typeof port.rename>[0], to: Parameters<typeof port.rename>[1]) => {
      probe?.attempted();
      const code = trace[operations] ?? 'OK';
      operations += 1;
      if (code !== 'OK') throw errorFor(code);
      port.rename(from, to);
    }
  };
  const dependencies: ConfigWriterDependencies = {
    ports: {
      fileSystem,
      sleep: async (milliseconds) => {
        waits.push(milliseconds);
        await probe?.wait();
      },
      platform: 'linux',
      processId: () => 42,
      newWriteToken: () => 'retry-trace'
    },
    reporting: {
      log: (message) => logs.push(message),
      metrics
    },
    revision: {
      nextRevision: () => ++revision,
      currentRevision: () => revision,
      recordWrittenText: () => {}
    }
  };

  const outcome = await writeConfigEdit(
    dependencies,
    FILE_PATH,
    {kind: 'set', path: ['config', 'fontSize'], value: 16},
    {checkPolicy: (segments, value) => checkWritePolicy(lastPathSegment(segments), value)}
  );
  return {outcome, operations, port, waits, logs, metrics, revision: () => revision};
};

test('a second filesystem attempt waits for the backoff to finish', async () => {
  const delay = Promise.withResolvers<void>();
  const events: string[] = [];
  const result = runConfigTrace(['EBUSY', 'OK'], {
    attempted: () => events.push('attempt'),
    wait: () => {
      events.push('waiting');
      return delay.promise;
    }
  });
  // Drain pending microtasks without depending on the duration of a real sleep.
  await new Promise<void>((resolve) => setImmediate(resolve));
  const beforeRelease = [...events];
  delay.resolve();
  await result;
  expect(beforeRelease).toEqual(['attempt', 'waiting']);
  expect(events).toEqual(['attempt', 'waiting', 'attempt']);
});

const assertConfigTrace = async (trace: readonly TraceStep[]) => {
  const expected = interpret(trace, 3, 50, true);
  const actual = await runConfigTrace(trace);
  expect(actual.outcome).toMatchObject(expectedConfigOutcome(expected));
  expect(actual.operations).toBe(expected.attempts);
  expect(actual.port.reads).toHaveLength(expected.attempts);
  expect(actual.port.writes).toHaveLength(expected.attempts);
  expect(actual.waits).toEqual(expected.waits);
  expect(actual.logs).toEqual(expectedConfigLogs(expected));
  expect(actual.metrics.snapshot()).toEqual(expectedConfigCounters(expected.waits.length));
  expect(actual.revision()).toBe(expected.succeeded ? 1 : 0);
  expect(JSON5.parse(actual.port.readFile(FILE_PATH) ?? '{}').config.fontSize).toBe(expected.succeeded ? 16 : 14);
};

type RenameTraceRun = {
  operations: number;
  waits: number[];
  events: {attempt: number; category: string; exhausted: boolean}[];
  terminalError: Error | null;
  thrown: {didThrow: false; error: null} | {didThrow: true; error: Error | null};
};

const runRenameTrace = (trace: readonly TraceStep[]): RenameTraceRun => {
  const waits: number[] = [];
  const events: {attempt: number; category: string; exhausted: boolean}[] = [];
  let operations = 0;
  let terminalError: Error | null = null;
  const rename = createRenameWithRetry({
    rename: () => {
      const code = trace[operations] ?? 'OK';
      operations += 1;
      if (code !== 'OK') {
        terminalError = errorFor(code);
        throw terminalError;
      }
    },
    onRetry: (event) => events.push(event),
    sleep: (milliseconds) => waits.push(milliseconds)
  });
  const thrown = captureThrown(() => rename('temporary', 'target'));
  return {operations, waits, events, terminalError, thrown};
};

const captureThrown = (operation: () => void): RenameTraceRun['thrown'] => {
  try {
    operation();
    return {didThrow: false, error: null};
  } catch (error) {
    return {didThrow: true, error: error instanceof Error ? error : null};
  }
};

const assertRenameTrace = (trace: readonly TraceStep[]) => {
  const expected = interpret(trace, 5, 40, false);
  const actual = runRenameTrace(trace);
  expect(actual.thrown.didThrow).toBe(!expected.succeeded);
  expect(actual.thrown.error).toBe(expected.succeeded ? null : actual.terminalError);
  expect(actual.operations).toBe(expected.attempts);
  expect(actual.waits).toEqual(expected.waits);
  expect(actual.events).toEqual(
    expected.errors.map(({attempt, code, exhausted}) => ({
      attempt,
      category: reportCategory(code),
      exhausted
    }))
  );
};

/** One pure policy trace agrees with the independent raw-code oracle. */
test('policy admits only the next transient attempt with its caller wait', () => {
  fc.assert(
    fc.property(traceArbitrary, fc.constantFrom(3, 5), (trace, maxAttempts) => {
      const gapMs = maxAttempts === 3 ? 50 : 40;
      const linear = maxAttempts === 3;
      const expected = interpret(trace, maxAttempts, gapMs, linear);
      expect(decideRetry('success', 1, {maxAttempts, gapMs, schedule: linear ? 'linear' : 'fixed'})).toEqual({
        kind: 'stop'
      });
      const waits: number[] = [];
      const operations: number[] = [];
      for (let attempt = 1; attempt <= maxAttempts; ) {
        operations.push(attempt);
        const code = trace[attempt - 1] ?? 'OK';
        if (code === 'OK') break;
        const refusal = classifyFileRefusal(code === 'UNKNOWN' ? undefined : code);
        const decision = decideRetry(refusal, attempt, {
          maxAttempts,
          gapMs,
          schedule: linear ? 'linear' : 'fixed'
        });
        if (decision.kind === 'stop') break;
        waits.push(decision.waitMs);
        attempt = decision.nextAttempt;
      }
      expect(operations).toEqual(Array.from({length: expected.attempts}, (_, index) => index + 1));
      expect(waits).toEqual(expected.waits);
    }),
    {numRuns: 100}
  );
});

test('rename wrapper preserves original terminal errors, reports and fixed waits', () => {
  fc.assert(fc.property(traceArbitrary, assertRenameTrace), {numRuns: 100});
});

for (const {name, trace} of renameBoundaryTraces) {
  test(`rename wrapper matches the oracle: ${name}`, () => assertRenameTrace(trace));
}

test('real config writer matches full operation and report traces', async () => {
  await fc.assert(fc.asyncProperty(traceArbitrary, assertConfigTrace), {numRuns: 80});
});

for (const {name, trace} of configBoundaryTraces) {
  test(`real config writer matches the oracle: ${name}`, () => assertConfigTrace(trace));
}

test('the trace oracle rejects a mutant that retries after budget exhaustion', () => {
  const mutantProperty = fc.property(
    fc.constantFrom<TraceStep>('EPERM', 'EACCES', 'EBUSY'),
    fc.constantFrom(3, 5),
    (code, maxAttempts) => {
      const linear = maxAttempts === 3;
      const trace = Array.from({length: maxAttempts}, () => code);
      const expected = interpret(trace, maxAttempts, linear ? 50 : 40, linear);
      const refusal = code === 'EBUSY' ? 'busy' : 'permission';
      const actual = retryAfterBudgetMutant(refusal, maxAttempts);
      return actual.kind === (expected.errors.at(-1)?.exhausted ? 'stop' : 'retry');
    }
  );

  expect(() => fc.assert(mutantProperty, {numRuns: 20})).toThrow();
});
