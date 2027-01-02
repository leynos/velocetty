/** @file Checks generated session requests and exactly-once cleanup. */
import {expect, test} from 'bun:test';
import fc from 'fast-check';

import type {BrowserTerminalHost, HostEvent, TerminalRequest, TerminalSize} from '../../lib/transport';
import {connectSession} from '../browser-terminal/session';
import {fastCheckRunCount} from '../testUtils/fast-check-runs';

type SessionId = 'A' | 'B';
type SessionAction =
  | {readonly type: 'input'; readonly session: SessionId; readonly text: string}
  | {readonly type: 'resize'; readonly session: SessionId; readonly size: TerminalSize}
  | {readonly type: 'data'; readonly session: SessionId; readonly length: number}
  | {readonly type: 'ack'; readonly session: SessionId}
  | {readonly type: 'exit'; readonly session: SessionId; readonly code: number}
  | {readonly type: 'close'; readonly session: SessionId};

const sessionArbitrary = fc.constantFrom<SessionId>('A', 'B');
const sizeArbitrary: fc.Arbitrary<TerminalSize> = fc.record({
  cols: fc.integer({min: 1, max: 240}),
  rows: fc.integer({min: 1, max: 100})
});
const actionArbitrary: fc.Arbitrary<SessionAction> = fc.oneof(
  fc.record({type: fc.constant('input' as const), session: sessionArbitrary, text: fc.string({maxLength: 40})}),
  fc.record({type: fc.constant('resize' as const), session: sessionArbitrary, size: sizeArbitrary}),
  fc.record({type: fc.constant('data' as const), session: sessionArbitrary, length: fc.integer({min: 0, max: 4096})}),
  fc.record({type: fc.constant('ack' as const), session: sessionArbitrary}),
  fc.record({type: fc.constant('exit' as const), session: sessionArbitrary, code: fc.integer({min: 0, max: 255})}),
  fc.record({type: fc.constant('close' as const), session: sessionArbitrary})
);

const INITIAL_SIZE: TerminalSize = {cols: 80, rows: 24};

/** Creates two session connections over one recording host boundary. */
const createSessionHarness = () => {
  const requests: TerminalRequest[] = [];
  const listeners = new Map<SessionId, (event: HostEvent) => void>();
  const unsubscribeCounts: Record<SessionId, number> = {A: 0, B: 0};
  const disabledCounts: Record<SessionId, number> = {A: 0, B: 0};
  const writes: Record<SessionId, number[]> = {A: [], B: []};
  const callbacks: Record<SessionId, Array<() => void>> = {A: [], B: []};
  const makePort = (session: SessionId): BrowserTerminalHost => ({
    send: (request) => requests.push(request),
    subscribe: (receive) => {
      listeners.set(session, receive);
      return () => {
        unsubscribeCounts[session] += 1;
        if (listeners.get(session) === receive) listeners.delete(session);
      };
    }
  });
  const surfaces = {
    A: {
      write: (bytes: Uint8Array, done: () => void) => {
        writes.A.push(bytes.length);
        callbacks.A.push(done);
      },
      disableInput: () => {
        disabledCounts.A += 1;
      }
    },
    B: {
      write: (bytes: Uint8Array, done: () => void) => {
        writes.B.push(bytes.length);
        callbacks.B.push(done);
      },
      disableInput: () => {
        disabledCounts.B += 1;
      }
    }
  };
  const connections = {
    A: connectSession(makePort('A'), 'A', INITIAL_SIZE, surfaces.A),
    B: connectSession(makePort('B'), 'B', INITIAL_SIZE, surfaces.B)
  };
  const deliverData = (session: SessionId, length: number) => {
    const event: HostEvent = {type: 'data', session, bytes: new Uint8Array(length)};
    for (const receive of listeners.values()) receive(event);
  };
  const acknowledge = (session: SessionId) => callbacks[session].shift()?.();
  const deliverExit = (session: SessionId, code: number) => {
    const event: HostEvent = {type: 'exit', session, code};
    for (const receive of listeners.values()) receive(event);
  };

  return {
    acknowledge,
    callbacks,
    connections,
    deliverData,
    deliverExit,
    disabledCounts,
    listeners,
    requests,
    unsubscribeCounts,
    writes
  };
};

type SessionHarness = ReturnType<typeof createSessionHarness>;
type LifecycleModel = {
  readonly active: Record<SessionId, boolean>;
  readonly callbacks: Record<SessionId, number[]>;
  readonly disabled: Record<SessionId, number>;
  readonly requests: TerminalRequest[];
  readonly subscriptions: Record<SessionId, number>;
  readonly writes: Record<SessionId, number[]>;
};

const createLifecycleModel = (): LifecycleModel => ({
  active: {A: true, B: true},
  callbacks: {A: [], B: []},
  disabled: {A: 0, B: 0},
  requests: [
    {type: 'open', session: 'A', size: INITIAL_SIZE},
    {type: 'open', session: 'B', size: INITIAL_SIZE}
  ],
  subscriptions: {A: 0, B: 0},
  writes: {A: [], B: []}
});

const requestInput = (action: Extract<SessionAction, {type: 'input'}>, model: LifecycleModel) => {
  if (!action.text) return;
  if (model.active[action.session]) {
    model.requests.push({type: 'input', session: action.session, bytes: new TextEncoder().encode(action.text)});
  }
};

const requestResize = (action: Extract<SessionAction, {type: 'resize'}>, model: LifecycleModel) => {
  if (model.active[action.session]) {
    model.requests.push({type: 'resize', session: action.session, size: action.size});
  }
};

const requestData = (action: Extract<SessionAction, {type: 'data'}>, model: LifecycleModel) => {
  if (action.length === 0) return;
  if (model.active[action.session]) {
    model.writes[action.session].push(action.length);
    model.callbacks[action.session].push(action.length);
  }
};

const acknowledgeWrite = (action: Extract<SessionAction, {type: 'ack'}>, model: LifecycleModel) => {
  const length = model.callbacks[action.session].shift();
  if (length !== undefined && model.active[action.session]) {
    model.requests.push({type: 'credit', session: action.session, bytes: length});
  }
};

const closeSession = (session: SessionId, model: LifecycleModel) => {
  if (!model.active[session]) return;
  model.active[session] = false;
  model.subscriptions[session] += 1;
  model.requests.push({type: 'close', session});
};

const exitSession = (action: Extract<SessionAction, {type: 'exit'}>, model: LifecycleModel) => {
  if (!model.active[action.session]) return;
  model.disabled[action.session] += 1;
  closeSession(action.session, model);
};

const applyAction = (action: SessionAction, model: LifecycleModel, harness: SessionHarness) => {
  switch (action.type) {
    case 'input': {
      requestInput(action, model);
      harness.connections[action.session].input(action.text);
      return;
    }
    case 'resize': {
      requestResize(action, model);
      harness.connections[action.session].resize(action.size);
      return;
    }
    case 'data': {
      requestData(action, model);
      harness.deliverData(action.session, action.length);
      return;
    }
    case 'ack': {
      acknowledgeWrite(action, model);
      harness.acknowledge(action.session);
      return;
    }
    case 'exit': {
      exitSession(action, model);
      harness.deliverExit(action.session, action.code);
      return;
    }
    case 'close': {
      closeSession(action.session, model);
      harness.connections[action.session].close();
      return;
    }
  }
};

const assertLifecycleTrace = (actions: readonly SessionAction[]) => {
  const harness = createSessionHarness();
  const model = createLifecycleModel();
  for (const action of actions) {
    applyAction(action, model, harness);
    expect(harness.requests).toEqual(model.requests);
    expect(harness.unsubscribeCounts).toEqual(model.subscriptions);
    expect(harness.disabledCounts).toEqual(model.disabled);
    expect(harness.writes).toEqual(model.writes);
    expect(harness.listeners.size).toBe(Object.values(model.active).filter(Boolean).length);
    expect(harness.callbacks.A).toHaveLength(model.callbacks.A.length);
    expect(harness.callbacks.B).toHaveLength(model.callbacks.B.length);
  }
};

test('generated session lifecycles release each subscription and close once', () => {
  fc.assert(fc.property(fc.array(actionArbitrary, {minLength: 1, maxLength: 32}), assertLifecycleTrace), {
    numRuns: fastCheckRunCount()
  });
});
