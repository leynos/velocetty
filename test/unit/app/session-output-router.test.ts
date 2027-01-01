/** @file Main-process output IPC routing and lifecycle. */
import {describe, expect, mock, test} from 'bun:test';
import {createOffsetSeededChannelFactory} from '../../testUtils/seed-output-offset';
import fc from 'fast-check';
import {fastCheckRunCount} from '../../testUtils/fast-check-runs';
import {asSessionId} from '../../../app/utils/shared-ids';
import type {SessionOutputChannelFactory, SessionOutputExhaustionHandler} from '../../../app/session-output-router';

import {createSessionOutputExhaustionHandler, SessionOutputRouter} from '../../../app/session-output-router';
import {OUTPUT_HIGH_WATER_BYTES, OUTPUT_LOW_WATER_BYTES} from '../../../app/session-output-flow';
import type {SessionOutputRouterDiagnostics, SessionOutputTransition} from '../../../app/session-output-router';
import type {BackpressureWarning, SessionOutputBarrierOutcome} from '../../../app/runtime/output-diagnostics';

class FakeRpc {
  listeners = new Map<string, (payload: unknown) => void>();
  sent: Array<{event: string; payload: unknown}> = [];

  on(event: string, listener: (payload: unknown) => void): void {
    this.listeners.set(event, listener);
  }

  emit(event: string, payload: unknown): void {
    this.sent.push({event, payload});
  }

  dispatch(event: string, payload: unknown): void {
    this.listeners.get(event)?.(payload);
  }
}

class FakeSession {
  private readonly listeners = new Map<string, (data?: string) => void>();

  constructor(readonly uid: string) {}
  exitCalls = 0;

  on(event: 'data' | 'exit' | 'pty ready', listener: (data?: string) => void): void {
    this.listeners.set(event, listener);
  }

  exit(): void {
    this.exitCalls += 1;
    this.listeners.get('exit')?.();
  }

  notifyPtyReady(): void {
    this.listeners.get('pty ready')?.();
  }

  pty = {
    pauseCount: 0,
    resumeCount: 0,
    pause() {
      this.pauseCount += 1;
    },
    resume() {
      this.resumeCount += 1;
    }
  };
  batcher: {flush(): void} | null = null;

  emitData(data: string): void {
    this.listeners.get('data')?.(this.uid + data);
  }
}

const createRouter = (
  rpc: FakeRpc,
  transitions: SessionOutputTransition[],
  options: {
    diagnostics?: SessionOutputRouterDiagnostics;
    onExhausted?: SessionOutputExhaustionHandler;
    channelFactory?: SessionOutputChannelFactory;
  } = {}
) => {
  const router = new SessionOutputRouter(
    (data) => rpc.emit('session data', data),
    (payload) => rpc.emit('session output barrier', payload),
    (transition) => transitions.push(transition),
    options.diagnostics,
    {onOutputOffsetExhausted: options.onExhausted, channelFactory: options.channelFactory}
  );
  router.register(rpc);
  return router;
};

describe('SessionOutputRouter', () => {
  test('routes acknowledgements, ignores malformed and unknown sessions, and reapplies pause on PTY replacement', () => {
    const rpc = new FakeRpc();
    const transitions: SessionOutputTransition[] = [];
    const router = createRouter(rpc, transitions);
    const uid = '33f4a8f4-4f89-4bcf-b7e8-0c929a3799f2';
    const session = new FakeSession(uid);
    router.attach(uid, session);
    session.emitData('x'.repeat(OUTPUT_HIGH_WATER_BYTES));
    expect(session.pty.pauseCount).toBe(1);

    const oldPty = session.pty;
    session.pty = {
      pauseCount: 0,
      resumeCount: 0,
      pause() {
        this.pauseCount += 1;
      },
      resume() {
        this.resumeCount += 1;
      }
    };
    session.notifyPtyReady();
    expect(oldPty.pauseCount).toBe(1);
    expect(session.pty.pauseCount).toBe(1);

    rpc.dispatch('session output ack', {uid: '1324d240-5712-49d5-936e-a35b9896629e', bytes: OUTPUT_HIGH_WATER_BYTES});
    rpc.dispatch('session output ack', {uid, bytes: -1});
    expect(session.exitCalls).toBe(0);
    expect(session.pty.resumeCount).toBe(0);
    rpc.dispatch('session output ack', {uid, bytes: OUTPUT_HIGH_WATER_BYTES});
    expect(session.pty.resumeCount).toBe(1);
    expect(transitions.map(({transition}) => transition)).toEqual(['paused', 'reapplied', 'resumed']);
    expect(transitions[0]).toMatchObject({
      producedBytes: OUTPUT_HIGH_WATER_BYTES,
      acknowledgedBytes: 0,
      pendingBytes: OUTPUT_HIGH_WATER_BYTES
    });
  });

  test('terminates only the exhausted session and leaves its peer writable', () => {
    const rpc = new FakeRpc();
    const session = new FakeSession('33f4a8f4-4f89-4bcf-b7e8-0c929a3799f2');
    const peer = new FakeSession('1324d240-5712-49d5-936e-a35b9896629e');
    const router = createRouter(rpc, [], {
      onExhausted: createSessionOutputExhaustionHandler(new Map([[session.uid, session]])),
      channelFactory: createOffsetSeededChannelFactory(session.uid, Number.MAX_SAFE_INTEGER)
    });
    router.attach(session.uid, session);
    router.attach(peer.uid, peer);

    session.emitData('unrepresentable');
    session.emitData('late');
    peer.emitData('still live');

    expect(session.exitCalls).toBe(1);
    expect(peer.exitCalls).toBe(0);
    expect(rpc.sent).toEqual([{event: 'session data', payload: `${peer.uid}still live`}]);
  });

  test('an exhausted stale channel cannot terminate a replacement session', () => {
    const rpc = new FakeRpc();
    const uid = '33f4a8f4-4f89-4bcf-b7e8-0c929a3799f2';
    const stale = new FakeSession(uid);
    const current = new FakeSession(uid);
    const sessions = new Map([[uid, stale]]);
    const onExhausted = mock(createSessionOutputExhaustionHandler(sessions));
    const router = createRouter(rpc, [], {
      onExhausted,
      channelFactory: createOffsetSeededChannelFactory(uid, Number.MAX_SAFE_INTEGER, 0)
    });
    router.attach(uid, stale);
    // The owner has changed, but the previous channel can still deliver its final data.
    sessions.set(uid, current);
    stale.emitData('exhausted');
    expect(onExhausted).toHaveBeenCalledWith(uid, stale);
    router.attach(uid, current);

    stale.emitData('must be ignored');
    current.emitData('current');

    expect(stale.exitCalls).toBe(0);
    expect(current.exitCalls).toBe(0);
    expect(rpc.sent).toEqual([{event: 'session data', payload: `${uid}current`}]);
  });

  test('natural exit retires the session before late data or restore requests arrive', () => {
    const rpc = new FakeRpc();
    const router = createRouter(rpc, []);
    const session = new FakeSession('33f4a8f4-4f89-4bcf-b7e8-0c929a3799f2');
    router.attach(session.uid, session);
    session.exit();
    session.emitData('late');
    rpc.dispatch('session output restore', {uid: session.uid, token: 1});
    expect(rpc.sent).toEqual([]);
  });

  test('flushes pending output before the matching restore barrier and closes all sessions', () => {
    const rpc = new FakeRpc();
    const router = createRouter(rpc, []);
    const uid = '33f4a8f4-4f89-4bcf-b7e8-0c929a3799f2';
    const session = new FakeSession(uid);
    session.batcher = {flush: () => session.emitData('€')};
    router.attach(uid, session);

    session.emitData('');
    rpc.dispatch('session output restore', {uid, token: 9});
    expect(rpc.sent).toEqual([
      {event: 'session data', payload: `${uid}€`},
      {event: 'session output barrier', payload: {uid, token: 9, bytes: 3}}
    ]);
    router.closeAll();
    session.emitData('late');
    rpc.dispatch('session output restore', {uid, token: 10});
    expect(rpc.sent).toHaveLength(2);

    const replacement = new FakeSession(uid);
    router.attach(uid, replacement);
    replacement.emitData('B');
    rpc.dispatch('session output restore', {uid, token: 11});
    expect(rpc.sent.slice(2)).toEqual([
      {event: 'session data', payload: `${uid}B`},
      {event: 'session output barrier', payload: {uid, token: 11, bytes: 1}}
    ]);
  });

  test('warns without payloads and finishes bounded barrier spans on every normal or throwing path', () => {
    const rpc = new FakeRpc();
    const warnings: BackpressureWarning[] = [];
    const outcomes: SessionOutputBarrierOutcome[] = [];
    const diagnostics: SessionOutputRouterDiagnostics = {
      recordRejectedIpc: (event) => warnings.push(event),
      beginSessionOutputBarrier: () => (outcome) => outcomes.push(outcome)
    };
    const router = createRouter(rpc, [], {diagnostics});
    const uid = '33f4a8f4-4f89-4bcf-b7e8-0c929a3799f2';
    const session = new FakeSession(uid);
    router.attach(uid, session);
    session.emitData('a');

    rpc.dispatch('session output ack', {uid, bytes: -1, content: 'must not be logged'});
    rpc.dispatch('session output ack', {uid: 'invalid-uid', bytes: -1, content: 'must not be logged'});
    rpc.dispatch('session output ack', {uid, bytes: 2});
    rpc.dispatch('session output restore', {uid, token: -1, content: 'must not be logged'});
    rpc.dispatch('session output restore', {uid, token: 4});
    session.exit();
    rpc.dispatch('session output restore', {uid, token: 5});

    const failingSession = new FakeSession(uid);
    failingSession.batcher = {
      flush() {
        throw new Error('test flush failure');
      }
    };
    router.attach(uid, failingSession);
    expect(() => rpc.dispatch('session output restore', {uid, token: 6})).toThrow('test flush failure');

    expect(warnings).toEqual([
      {category: 'invalid-payload', uid: asSessionId(uid)},
      {category: 'invalid-payload'},
      {category: 'out-of-range-ack', uid: asSessionId(uid)},
      {category: 'invalid-payload', uid: asSessionId(uid)}
    ]);
    expect(JSON.stringify(warnings)).not.toContain('must not be logged');
    expect(outcomes).toEqual(['barrier-emitted', 'session-closed', 'failed']);
  });
});

const uid = '33f4a8f4-4f89-4bcf-b7e8-0c929a3799f2';
const event = fc.constantFrom(
  ...(['produce', 'parse', 'ack', 'restore', 'replace', 'exit', 'close', 'attach'] as const)
);
type RouterEvent = typeof event extends fc.Arbitrary<infer Value> ? Value : never;

class RouterModel {
  private readonly rpc = new FakeRpc();
  private readonly transitions: SessionOutputTransition[] = [];
  private readonly router = createRouter(this.rpc, this.transitions);
  private readonly expected: SessionOutputTransition['transition'][] = [];
  private session = new FakeSession(uid);
  private produced = 0;
  private parsed = 0;
  private acknowledged = 0;
  private paused = false;
  private active = false;
  private token = 0;

  private attach(): void {
    this.session = new FakeSession(uid);
    this.router.attach(uid, this.session);
    this.produced = this.parsed = this.acknowledged = 0;
    this.active = true;
    this.paused = false;
  }

  private produce(): void {
    this.session.emitData('x'.repeat(OUTPUT_LOW_WATER_BYTES));
    const sent = this.rpc.sent.splice(0);
    expect(sent.map((item) => item.event)).toEqual(this.active ? ['session data'] : []);
    if (!this.active) return;
    this.produced += OUTPUT_LOW_WATER_BYTES;
    if (!this.paused && this.produced - this.acknowledged >= OUTPUT_HIGH_WATER_BYTES) {
      this.expected.push('paused');
      this.paused = true;
    }
  }

  private ack(): void {
    this.rpc.dispatch('session output ack', {uid, bytes: this.parsed});
    if (!this.active) return;
    this.acknowledged = this.parsed;
    if (this.paused && this.produced - this.acknowledged <= OUTPUT_LOW_WATER_BYTES) {
      this.expected.push('resumed');
      this.paused = false;
    }
  }

  private restore(): void {
    const token = ++this.token;
    this.rpc.dispatch('session output restore', {uid, token});
    const barrier = {event: 'session output barrier', payload: {uid, token, bytes: this.produced}};
    expect(this.rpc.sent.splice(0)).toEqual(this.active ? [barrier] : []);
  }

  private replace(): void {
    this.session.pty = new FakeSession(uid).pty;
    this.session.notifyPtyReady();
    if (this.active && this.paused) this.expected.push('reapplied');
    expect(this.session.pty.pauseCount).toBe(Number(this.active && this.paused));
  }

  private retire(exit: boolean): void {
    if (exit) this.session.exit();
    else this.router.closeAll();
    this.active = false;
  }

  private readonly actions = {
    attach: () => this.attach(),
    produce: () => this.produce(),
    parse: () => {
      this.parsed = this.produced;
    },
    ack: () => this.ack(),
    restore: () => this.restore(),
    replace: () => this.replace(),
    exit: () => this.retire(true),
    close: () => this.retire(false)
  };

  step(action: RouterEvent): void {
    this.actions[action]();
    expect(this.transitions.map((item) => item.transition)).toEqual(this.expected);
    for (const transition of this.transitions) {
      expect(transition.pendingBytes).toBe(transition.producedBytes - transition.acknowledgedBytes);
    }
    expect(this.rpc.sent).toHaveLength(0);
  }
}

test('router transitions match parser progress, restore offsets and live PTY ownership', () => {
  const events = fc.array(event, {minLength: 1, maxLength: 60});
  fc.assert(
    fc.property(events, (steps) => {
      const model = new RouterModel();
      model.step('attach');
      for (let index = 0; index < 4; index++) model.step('produce');
      for (const step of steps) model.step(step);
    }),
    {numRuns: fastCheckRunCount(), seed: 316_058}
  );
}, 30_000);
