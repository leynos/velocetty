/** @file Main-process output IPC routing and lifecycle. */
import {describe, expect, test} from 'bun:test';

import {SessionOutputRouter} from '../../../app/session-output-router';
import {OUTPUT_HIGH_WATER_BYTES} from '../../../app/session-output-flow';
import type {SessionOutputTransition} from '../../../app/session-output-router';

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

  on(event: 'data' | 'exit' | 'pty ready', listener: (data?: string) => void): void {
    this.listeners.set(event, listener);
  }

  exit(): void {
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

const createRouter = (rpc: FakeRpc, transitions: SessionOutputTransition[]) => {
  const router = new SessionOutputRouter(
    (data) => rpc.emit('session data', data),
    (payload) => rpc.emit('session output barrier', payload),
    (transition) => transitions.push(transition)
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
});
