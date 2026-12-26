/** @file Generated retry traces against an independent operation interpreter. */
import {expect, test} from 'bun:test';
import fc from 'fast-check';
import JSON5 from 'json5';

import {type ConfigWriterDependencies, lastPathSegment, writeConfigEdit} from '../../app/config/config-file-writer';
import {createRenameWithRetry} from '../../app/config/keybindings-rename-retry';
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
    const transient = code === 'EPERM' || code === 'EACCES' || code === 'EBUSY';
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
  fc.assert(
    fc.property(traceArbitrary, (trace) => {
      const expected = interpret(trace, 5, 40, false);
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
      if (expected.succeeded) {
        expect(() => rename('temporary', 'target')).not.toThrow();
      } else {
        let didThrow = false;
        try {
          rename('temporary', 'target');
        } catch (error) {
          didThrow = true;
          expect(error).toBe(terminalError);
        }
        expect(didThrow).toBe(true);
      }
      expect(operations).toBe(expected.attempts);
      expect(waits).toEqual(expected.waits);
      expect(events).toEqual(
        expected.errors.map(({attempt, code, exhausted}) => ({
          attempt,
          category: reportCategory(code),
          exhausted
        }))
      );
    }),
    {numRuns: 100}
  );
});

test('real config writer repeats whole edits with linear asynchronous waits', async () => {
  await fc.assert(
    fc.asyncProperty(traceArbitrary, async (trace) => {
      const expected = interpret(trace, 3, 50, true);
      const port = createMemoryConfigFileSystem();
      port.setFile(FILE_PATH, '{config: {fontSize: 14}}');
      const waits: number[] = [];
      const logs: string[] = [];
      let operations = 0;
      let revision = 0;
      const fileSystem = {
        ...port,
        rename: (from: Parameters<typeof port.rename>[0], to: Parameters<typeof port.rename>[1]) => {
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
          },
          platform: 'linux',
          processId: () => 42,
          newWriteToken: () => 'retry-trace'
        },
        reporting: {
          log: (message) => {
            logs.push(message);
          }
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
      expect(outcome.kind).toBe(expected.succeeded ? 'written' : 'refused');
      expect(operations).toBe(expected.attempts);
      expect(port.reads).toHaveLength(expected.attempts);
      expect(waits).toEqual(expected.waits);
      expect(logs.filter((message) => message.startsWith('config writer retry attempt='))).toHaveLength(
        expected.waits.length
      );
      expect(revision).toBe(expected.succeeded ? 1 : 0);
      expect(JSON5.parse(port.readFile(FILE_PATH) ?? '{}').config.fontSize).toBe(expected.succeeded ? 16 : 14);
    }),
    {numRuns: 80}
  );
});
