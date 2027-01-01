/** @file Exercises offset exhaustion across the real main and renderer boundaries. */
import {createOffsetSeededChannelFactory} from '../testUtils/seed-output-offset';
import {applyMiddleware, legacy_createStore as createStore, type UnknownAction} from 'redux';
import {expect, spyOn, test} from 'bun:test';
import {SESSION_PTY_DATA} from '@shared/constants/sessions';
import {asSessionId} from '@shared/types/common';
import {isFunction, isObject, isString} from '@shared/types/guards';
import type {RendererCommandTransport} from '@shared/types/transport';
import {
  createSessionExitHandler,
  createSessionOutputExhaustionHandler,
  SessionOutputRouter,
  type SessionOutputSession
} from '../../app/session-output-router';
import {registerRendererTransportListeners} from '../../lib/bootstrap/renderer-bootstrap';
import {createWriteMiddleware} from '../../lib/store/write-middleware';
import {OutputRegistry} from '../../lib/utils/output-registry';
import {TerminalOutput, type OutputTerminal, type TerminalOutputOptions} from '../../lib/utils/terminal-output';
import type {OutputWriteDiagnosticsPort} from '../../lib/utils/output-write-diagnostics';
import type {RestoreReportEvent} from '../../lib/utils/output-restore-barrier';
import {createTransportMock} from '../testUtils/transport-mock';
import {
  createBootstrapActions,
  dispatchMock,
  plugins,
  resetFixture,
  store
} from '../testUtils/bootstrap-transport-fixture';

const limit = Number.MAX_SAFE_INTEGER;
const ownerUid = '33f4a8f4-4f89-4bcf-b7e8-0c929a3799f2';
const peerUid = '1324d240-5712-49d5-936e-a35b9896629e';
type HarnessOptions = {mainInitialOffset?: number; rendererInitialOffset?: number};
type HarnessLifecycle = {events: string[]; warnings: unknown[]};
type HarnessOutputBoundary = {outputs: OutputRegistry; diagnostics: OutputWriteDiagnosticsPort};

class BoundarySession implements SessionOutputSession {
  readonly pty = {pause: () => {}, resume: () => {}};
  readonly batcher = {flush: () => this.flushOutput?.()};
  private readonly listeners = new Map<'data' | 'exit' | 'pty ready', Array<(data?: string) => void>>();
  private flushOutput: (() => void) | undefined;
  private exited = false;
  exitCalls = 0;

  constructor(
    readonly uid: string,
    private readonly beforeExit?: () => void
  ) {}

  on(event: 'data' | 'exit' | 'pty ready', listener: (data?: string) => void): void {
    const listeners = this.listeners.get(event) ?? [];
    listeners.push(listener);
    this.listeners.set(event, listeners);
  }

  setFlushOutput(flush: () => void): void {
    this.flushOutput = flush;
  }

  emitOutput(data: string): void {
    if (this.exited) return;
    for (const listener of this.listeners.get('data') ?? []) listener(this.uid + data);
  }

  exit(): void {
    if (this.exited) return;
    this.beforeExit?.();
    this.exited = true;
    this.exitCalls += 1;
    this.batcher.flush();
    for (const listener of this.listeners.get('exit') ?? []) listener();
  }
}

const isDispatchableAction = (action: unknown): action is UnknownAction => {
  if (!isObject(action)) return false;
  if (!('type' in action)) return false;
  return isString(action.type);
};

const addSessionData: typeof import('../../lib/actions/sessions').addSessionData =
  ({uid, data, outputBytes}) =>
  (dispatch) => {
    dispatch({type: SESSION_PTY_DATA, uid: asSessionId(uid), data, outputBytes, now: 0});
  };

function createOutputBoundary({
  options,
  reports,
  cancellations,
  lifecycle
}: {
  options: HarnessOptions;
  reports: Map<string, RestoreReportEvent[]>;
  cancellations: Map<string, number>;
  lifecycle: HarnessLifecycle;
}): HarnessOutputBoundary {
  const outputs = new OutputRegistry((uid) => {
    const terminalOptions: TerminalOutputOptions = {
      report: (event) => reports.get(uid)?.push(event),
      scheduleAcknowledgement: (callback) => callback()
    };
    if (uid === ownerUid && options.rendererInitialOffset !== undefined) {
      terminalOptions.initialOffsets = {receivedBytes: options.rendererInitialOffset, completedBytes: 0};
    }
    return new TerminalOutput(() => () => cancellations.set(uid, (cancellations.get(uid) ?? 0) + 1), terminalOptions);
  });
  const diagnostics: OutputWriteDiagnosticsPort = {
    reportPluginFailure: () => {},
    rejectOutputOffset: () => lifecycle.events.push('renderer-invalid-offset'),
    reportOffsetExhaustion: () => {
      expect(outputs.lookup(ownerUid)).toBeUndefined();
      lifecycle.events.push('renderer-exhausted');
    }
  };
  return {outputs, diagnostics};
}

type TestTransport = ReturnType<typeof createTransportMock>['transportMock'];

function connectRenderer(
  transportMock: TestTransport,
  {outputs, diagnostics: outputDiagnostics}: HarnessOutputBoundary
) {
  const writer = createStore(
    (state = 0) => state,
    applyMiddleware(
      createWriteMiddleware({
        outputs,
        acknowledge: (uid, bytes) => transportMock.emit('session output ack', {uid: asSessionId(uid), bytes}),
        diagnostics: outputDiagnostics
      })
    )
  );
  dispatchMock.mockImplementation((action) => {
    if (!isDispatchableAction(action)) return;
    writer.dispatch(action);
    if (!('effect' in action)) return;
    if (!isFunction(action.effect)) return;
    action.effect();
  });

  const originalActions = createBootstrapActions();
  const actions = {
    ...originalActions,
    sessionActions: {...originalActions.sessionActions, addSessionData}
  };
  // SAFETY: The harness uses only synchronous emit, on and listener removal.
  const rendererTransport = transportMock as RendererCommandTransport;
  return registerRendererTransportListeners({
    actions,
    outputs,
    outputDiagnostics,
    plugins,
    store,
    transport: rendererTransport
  });
}

function connectMain(
  transportMock: TestTransport,
  options: HarnessOptions,
  lifecycle: HarnessLifecycle,
  sessions: ReadonlyMap<string, BoundarySession>
) {
  const router = new SessionOutputRouter(
    (data) => transportMock.emit('session data', data),
    (payload) => transportMock.emit('session output barrier', payload),
    undefined,
    {
      recordRejectedIpc: (event) => {
        lifecycle.warnings.push(event);
        if (event.category === 'output-offset-exhausted') lifecycle.events.push('main-exhausted');
      },
      beginSessionOutputBarrier: () => () => {}
    },
    {
      onOutputOffsetExhausted: createSessionOutputExhaustionHandler(sessions),
      channelFactory: createOffsetSeededChannelFactory(ownerUid, options.mainInitialOffset ?? 0)
    }
  );
  router.register(transportMock);
  return router;
}

function createHarness(options: HarnessOptions = {}) {
  resetFixture();
  const {transportMock} = createTransportMock();
  const reports = new Map<string, RestoreReportEvent[]>();
  const writes = new Map<string, Array<() => void>>();
  const acknowledgements: unknown[] = [];
  const barriers: unknown[] = [];
  const cancellations = new Map<string, number>();
  const lifecycle: HarnessLifecycle = {events: [], warnings: []};
  const boundary = createOutputBoundary({options, reports, cancellations, lifecycle});

  const {outputs} = boundary;
  const unregisterRenderer = connectRenderer(transportMock, boundary);
  const sessions = new Map<string, BoundarySession>();
  const router = connectMain(transportMock, options, lifecycle, sessions);
  transportMock.on('session output ack', (payload) => acknowledgements.push(payload));
  transportMock.on('session output barrier', (payload) => barriers.push(payload));

  transportMock.on('exit', createSessionExitHandler(sessions));

  function attachSession(session: BoundarySession): void {
    sessions.set(session.uid, session);
    router.attach(session.uid, session);
    session.on('exit', () => lifecycle.events.push(session.uid === ownerUid ? 'session-exit' : 'peer-exit'));
    session.on('exit', () => transportMock.emit('session exit', {uid: asSessionId(session.uid)}));
  }

  function attachOutput(uid: string, completesImmediately: boolean): TerminalOutput {
    reports.set(uid, []);
    const callbacks: Array<() => void> = [];
    writes.set(uid, callbacks);
    const output = outputs.ensureSession(uid);
    const terminal: OutputTerminal = {
      rows: 24,
      write(_data, complete) {
        if (completesImmediately) complete();
        else callbacks.push(complete);
      },
      refresh() {},
      onRender() {
        return {dispose() {}};
      }
    };
    // SAFETY: Presentation reads and writes only the supplied opacity property.
    output.attach(terminal, {style: {opacity: ''}} as HTMLElement);
    return output;
  }

  return {
    acknowledgements,
    attachOutput,
    attachSession,
    barriers,
    cancellations,
    outputs,
    reports,
    lifecycle,
    router,
    transportMock,
    writes,
    cleanup() {
      unregisterRenderer();
      outputs.closeAll();
      dispatchMock.mockImplementation(() => {});
      resetFixture();
    }
  };
}

function expectOnlyPendingData(harness: ReturnType<typeof createHarness>) {
  const dispatched = dispatchMock.mock.calls
    .map(([action]) => action)
    .filter((action) => isDispatchableAction(action))
    .filter((action) => action.type === SESSION_PTY_DATA);
  expect(dispatched).toMatchObject([{uid: ownerUid, data: 'pending'}]);
  expect(harness.writes.get(ownerUid)).toHaveLength(1);
}

function expectOnlyPendingFrame(harness: ReturnType<typeof createHarness>) {
  const frames = harness.transportMock.emit.mock.calls.filter(([event]) => event === 'session data');
  expect(frames).toEqual([['session data', ownerUid + 'pending']]);
  expectOnlyPendingData(harness);
}

test('main exhaustion exits one owner, cancels its restore and preserves the peer', () => {
  const harness = createHarness({mainInitialOffset: limit - Buffer.byteLength('pending')});
  try {
    const owner = new BoundarySession(ownerUid, () => {
      owner.emitOutput('late-after-close');
      expectOnlyPendingFrame(harness);
      harness.lifecycle.events.push('main-exit');
    });
    const peer = new BoundarySession(peerUid);
    harness.attachSession(owner);
    harness.attachSession(peer);
    const ownerOutput = harness.attachOutput(ownerUid, false);
    const peerOutput = harness.attachOutput(peerUid, true);

    owner.emitOutput('pending');
    expectOnlyPendingFrame(harness);
    owner.setFlushOutput(() => owner.emitOutput('unaccounted'));
    ownerOutput.updateVisibility(false, () => {});
    ownerOutput.updateVisibility(true, (token) =>
      harness.transportMock.emit('session output restore', {uid: asSessionId(ownerUid), token})
    );

    expect(owner.exitCalls).toBe(1);
    expect(peer.exitCalls).toBe(0);
    expect(harness.outputs.lookup(ownerUid)).toBeUndefined();
    expect(harness.outputs.lookup(peerUid)).toBe(peerOutput);
    expectOnlyPendingFrame(harness);
    expect(harness.lifecycle.warnings).toContainEqual({category: 'output-offset-exhausted', side: 'main'});
    expect(harness.lifecycle.events.slice(-4)).toEqual(['main-exhausted', 'main-exit', 'session-exit']);
    expect(harness.barriers).toEqual([]);
    expect(harness.reports.get(ownerUid)?.some((event) => event.kind === 'closed')).toBe(true);
    expect(harness.cancellations.get(ownerUid)).toBe(1);

    for (const complete of harness.writes.get(ownerUid) ?? []) complete();
    peer.emitOutput('still live');
    expect(owner.exitCalls).toBe(1);
    expect(peer.exitCalls).toBe(0);
    expect(harness.acknowledgements).toContainEqual({uid: asSessionId(peerUid), bytes: 10});
    expect(harness.acknowledgements).not.toContainEqual({uid: asSessionId(ownerUid), bytes: 7});
  } finally {
    harness.cleanup();
  }
});

test('renderer exhaustion closes its handle before diagnostics and exit, then ignores late completion', () => {
  const harness = createHarness({rendererInitialOffset: limit - Buffer.byteLength('pending')});
  try {
    const owner = new BoundarySession(ownerUid);
    const peer = new BoundarySession(peerUid);
    harness.attachSession(owner);
    harness.attachSession(peer);
    const ownerOutput = harness.attachOutput(ownerUid, false);
    const peerOutput = harness.attachOutput(peerUid, true);

    owner.emitOutput('pending');
    const writes = harness.writes.get(ownerUid);
    expect(writes).toHaveLength(1);
    ownerOutput.updateVisibility(false, () => {});
    ownerOutput.updateVisibility(true, (token) =>
      harness.transportMock.emit('session output restore', {uid: asSessionId(ownerUid), token})
    );
    expect(harness.barriers).toContainEqual({uid: asSessionId(ownerUid), token: 1, bytes: 7});

    expect(ownerOutput.recordReceivedBytes('')).toEqual({kind: 'accepted', total: limit});
    expectOnlyPendingData(harness);
    owner.emitOutput('overflow');
    expectOnlyPendingData(harness);

    expect(harness.lifecycle.events.slice(-2)).toEqual(['renderer-exhausted', 'session-exit']);
    expect(owner.exitCalls).toBe(1);
    expect(peer.exitCalls).toBe(0);
    expect(harness.outputs.lookup(ownerUid)).toBeUndefined();
    expect(harness.outputs.lookup(peerUid)).toBe(peerOutput);
    expect(harness.reports.get(ownerUid)?.some((event) => event.kind === 'closed')).toBe(true);
    expect(harness.cancellations.get(ownerUid)).toBe(1);

    harness.transportMock.emit('session data', `${ownerUid}late data`);
    expect(harness.outputs.lookup(ownerUid)).toBeUndefined();
    expect(owner.exitCalls).toBe(1);

    for (const complete of writes ?? []) complete();
    peer.emitOutput('still live');
    expect(owner.exitCalls).toBe(1);
    expect(peer.exitCalls).toBe(0);
    expect(harness.acknowledgements).toContainEqual({uid: asSessionId(peerUid), bytes: 10});
    expect(harness.acknowledgements).not.toContainEqual({uid: asSessionId(ownerUid), bytes: 7});
  } finally {
    harness.cleanup();
  }
});

test('malformed renderer exit requests never look up a session', () => {
  const session = new BoundarySession('1');
  const sessions = new Map([[session.uid, session]]);
  const lookup = spyOn(sessions, 'get');
  const exit = createSessionExitHandler(sessions);
  for (const request of [null, 1, '1', {}, {uid: 1}, {uid: null}]) exit(request);
  expect(lookup).not.toHaveBeenCalled();
  expect(session.exitCalls).toBe(0);
  exit({uid: session.uid});
  expect(session.exitCalls).toBe(1);
});
