/** @file Exercise the desktop event contract with generated renderer messages. */
import {expect, test} from 'bun:test';
import fc from 'fast-check';
import {validEvent} from '../../app/ipc/events';
import {fastCheckRunCount} from '../testUtils/fast-check-runs';

type Channel = Parameters<typeof validEvent>[0];
const runs = {numRuns: fastCheckRunCount()};
const id = fc.string({minLength: 1, maxLength: 32});
const dimension = fc.integer({min: 1, max: 4096});
const count = fc.nat();
const session = fc.record({uid: id});
// Each no-argument event carries an explicit undefined value through the transport.
const noPayload = undefined;
const none = fc.constant(noPayload);
const timing = {sampleCount: count, totalMs: count, maxMs: count, lastMs: count};
const metrics = fc.record({
  inputKeydownToSend: fc.record(timing),
  frameTiming: fc.record({...timing, longFrameCount: count, longFrameThresholdMs: count}),
  reportIntervalMs: count,
  updatedAtMs: count
});
const messages = {
  close: none,
  maximize: none,
  minimize: none,
  unmaximize: none,
  'quit and install': none,
  'ensure session': none,
  init: fc.oneof(fc.constant(null), none),
  command: id,
  data: fc.record({
    uid: fc.option(id),
    data: fc.string(),
    escaped: fc.oneof(fc.boolean(), fc.constant('executable')),
    inputSentAtMs: count
  }),
  exit: session,
  'open external': fc.record({url: fc.constantFrom('https://example.org/', 'http://example.org/help')}),
  'open context menu': fc.string(),
  'open hamburger menu': fc.record({x: fc.integer(), y: fc.integer()}),
  'session output ack': fc.record({uid: id, bytes: count}),
  'session output restore': fc.record({uid: id, token: count}),
  resize: fc.record({uid: id, rows: dimension, cols: dimension}),
  'info renderer': fc.record({
    uid: id,
    type: fc.constantFrom('DOM', 'Canvas', 'WebGL'),
    reason: fc.constantFrom('context-loss', 'pool-evicted', 'webgl-init-failed'),
    runtimeMetrics: metrics
  }),
  new: fc.record(
    {
      cwd: fc.string({minLength: 1, maxLength: 128}).filter((value) => !value.includes('\0')),
      profile: id,
      activeUid: fc.option(id),
      isNewGroup: fc.boolean(),
      rows: dimension,
      cols: dimension,
      splitDirection: fc.constantFrom('HORIZONTAL', 'VERTICAL')
    },
    {requiredKeys: []}
  )
} satisfies Record<Channel, fc.Arbitrary<unknown>>;

test('external links reject non-HTTP schemes at the event boundary', () => {
  for (const url of ['file:///private/config', 'javascript:alert(1)', 'ssh://example.org', 'data:text/plain,hello']) {
    expect(validEvent('open external', {url})).toBe(false);
  }
});

function checkMessages(channel: Channel, payloads: fc.Arbitrary<unknown>) {
  fc.assert(
    fc.property(payloads, fc.string(), (payload, field) => {
      expect(validEvent(channel, payload)).toBe(true);
      expect(validEvent(channel, false)).toBe(false);
      const extended = Object.assign({}, payload, {[`extra-${field}`]: true});
      expect(validEvent(channel, extended)).toBe(false);
    }),
    runs
  );
}

// SAFETY: messages is a closed literal checked against every channel above.
for (const channel of Object.keys(messages) as Channel[]) {
  test(`renderer event ${channel} accepts its message and rejects unexpected fields`, () => {
    checkMessages(channel, messages[channel]);
  });
}

const boundary = fc.oneof(fc.constantFrom(-1, 0, 1, 1.5, 4096, 4097), fc.integer({min: -5, max: 5000}));

test('new and resize accept only integer dimensions in the terminal range', () => {
  fc.assert(
    fc.property(boundary, fc.constantFrom('rows', 'cols'), (value, field) => {
      const valid = Number.isInteger(value) && value >= 1 && value <= 4096;
      expect(validEvent('resize', {uid: 'session', rows: 24, cols: 80, [field]: value})).toBe(valid);
      expect(validEvent('new', {[field]: value})).toBe(valid);
    }),
    runs
  );
});

test('acknowledgement and restore counters are non-negative integers', () => {
  fc.assert(
    fc.property(boundary, (value) => {
      const valid = Number.isInteger(value) && value >= 0;
      expect(validEvent('session output ack', {uid: 'session', bytes: value})).toBe(valid);
      expect(validEvent('session output restore', {uid: 'session', token: value})).toBe(valid);
    }),
    runs
  );
});

test('command and session identifiers require 1 to 1024 characters', () => {
  const lengths = fc.oneof(fc.constantFrom(0, 1, 1024, 1025), fc.nat(1100));
  fc.assert(
    fc.property(lengths, (length) => {
      const uid = 'a'.repeat(length);
      const valid = length >= 1 && length <= 1024;
      expect(validEvent('command', uid)).toBe(valid);
      expect(validEvent('exit', {uid})).toBe(valid);
      expect(validEvent('new', {profile: uid})).toBe(valid);
    }),
    runs
  );
});

test('runtime summaries require complete, finite metric groups when present', () => {
  const renderer = {uid: 'term', type: 'DOM'};
  expect(validEvent('info renderer', renderer)).toBe(true);
  expect(validEvent('info renderer', {...renderer, runtimeMetrics: {}})).toBe(false);
  fc.assert(
    fc.property(metrics, (summary) => {
      const inputKeydownToSend = {...summary.inputKeydownToSend, lastMs: 0.5};
      const frameTiming = {...summary.frameTiming, totalMs: 0.25};
      const accepts = (runtimeMetrics: unknown) => validEvent('info renderer', {...renderer, runtimeMetrics});
      expect(accepts({...summary, inputKeydownToSend, frameTiming})).toBe(true);
      const scalars = {reportIntervalMs: summary.reportIntervalMs, updatedAtMs: summary.updatedAtMs};
      expect(accepts({...scalars, frameTiming})).toBe(false);
      expect(accepts({...scalars, inputKeydownToSend})).toBe(false);
      for (const field of ['updatedAtMs', 'reportIntervalMs']) {
        expect(accepts({...summary, [field]: -1})).toBe(false);
      }
      for (const group of ['inputKeydownToSend', 'frameTiming'] as const) {
        for (const patch of [{sampleCount: 1.5}, {maxMs: Infinity}, {lastMs: -1}, {totalMs: '1'}, {extra: 0}]) {
          expect(accepts({...summary, [group]: {...summary[group], ...patch}})).toBe(false);
        }
      }
      for (const patch of [{longFrameCount: 1.5}, {longFrameCount: -1}, {longFrameThresholdMs: -1}]) {
        expect(accepts({...summary, frameTiming: {...frameTiming, ...patch}})).toBe(false);
      }
    }),
    runs
  );
});

test('a working directory is non-empty, bounded and free of NULs', () => {
  for (const size of [0, 1, 4096, 4097]) {
    expect(validEvent('new', {cwd: 'x'.repeat(size)})).toBe(size === 1 || size === 4096);
  }
  fc.assert(
    fc.property(fc.string(), fc.string(), (left, right) => {
      expect(validEvent('new', {cwd: left + '\0' + right})).toBe(false);
    }),
    runs
  );
});
