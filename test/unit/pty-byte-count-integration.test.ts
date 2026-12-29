/** @file Exercises PTY byte accounting from main-process batching through renderer acknowledgement. */
import {applyMiddleware, legacy_createStore as createStore} from 'redux';
import {thunk} from 'redux-thunk';
import {describe, expect, test} from 'bun:test';

import DataBatcher from '../../app/session-data-batcher';
import type {SessionOutputSession} from '../../app/session-output-router';
import {SessionOutputRouter} from '../../app/session-output-router';
import {createWriteMiddleware} from '../../lib/store/write-middleware';
import effects from '../../lib/utils/effects';
import {TerminalOutput, type OutputTerminal} from '../../lib/utils/terminal-output';
import {OutputRegistry} from '../../lib/utils/output-registry';
import {registerTransportListeners} from '../../lib/bootstrap/renderer-bootstrap';
import {createBootstrapActions, plugins} from '../testUtils/bootstrap-transport-fixture';
import {registerModuleMock} from '../testUtils/mock-module';
import type {IpcCommands, MainEvents, RendererEvents} from '@shared/types/common';
import type {RendererCommandTransport} from '@shared/types/transport';
import {acceptedOffsetTotal} from '../testUtils/accepted-offset-total';

const uid = '33f4a8f4-4f89-4bcf-b7e8-0c929a3799f2';
const noSchedule = () => () => {};
const highSurrogate = '\uD83D';
const lowSurrogate = '\uDE00';
const emoji = highSurrogate + lowSurrogate;

type TransportSubscription = {original: unknown; wrapped: (payload: unknown) => void};

class RendererTransportFixture implements RendererCommandTransport {
  private readonly subscriptions = new Map<keyof RendererEvents, Set<TransportSubscription>>();

  invoke<Command extends keyof IpcCommands>(
    _channel: Command,
    ..._args: Parameters<IpcCommands[Command]>
  ): Promise<ReturnType<IpcCommands[Command]>> {
    throw new Error('Unexpected command invocation in output integration test.');
  }

  emit<Event extends keyof MainEvents>(
    _event: Event,
    ..._payload: [MainEvents[Event]] extends [never] ? [] : [payload: MainEvents[Event]]
  ): boolean {
    throw new Error('Unexpected renderer-to-main event in output integration test.');
  }

  on<Event extends keyof RendererEvents>(event: Event, listener: (payload: RendererEvents[Event]) => void): this {
    const subscriptions = this.subscriptions.get(event) ?? new Set<TransportSubscription>();
    subscriptions.add({
      original: listener,
      wrapped: (payload) => {
        // SAFETY: emitToRenderer dispatches each payload under its matching event key.
        listener(payload as RendererEvents[Event]);
      }
    });
    this.subscriptions.set(event, subscriptions);
    return this;
  }

  once<Event extends keyof RendererEvents>(event: Event, listener: (payload: RendererEvents[Event]) => void): this {
    const onceListener = (payload: RendererEvents[Event]): void => {
      this.off(event, onceListener);
      listener(payload);
    };
    return this.on(event, onceListener);
  }

  off<Event extends keyof RendererEvents>(event: Event, listener: (payload: RendererEvents[Event]) => void): this {
    const subscriptions = this.subscriptions.get(event);
    if (!subscriptions) return this;
    for (const subscription of subscriptions) {
      if (subscription.original === listener) subscriptions.delete(subscription);
    }
    if (subscriptions.size === 0) this.subscriptions.delete(event);
    return this;
  }

  removeAllListeners(event?: keyof RendererEvents): this {
    if (event) this.subscriptions.delete(event);
    else this.subscriptions.clear();
    return this;
  }

  destroy(): void {
    this.removeAllListeners();
  }

  emitToRenderer<Event extends keyof RendererEvents>(event: Event, payload: RendererEvents[Event]): void {
    for (const subscription of this.subscriptions.get(event) ?? []) subscription.wrapped(payload);
  }
}

class RecordingOutputRegistry extends OutputRegistry {
  readonly receivedOffsets: number[] = [];

  override reserveSourceBytes(sessionUid: string, data: string) {
    const result = super.reserveSourceBytes(sessionUid, data);
    const offset = acceptedOffsetTotal(result);
    this.receivedOffsets.push(offset);
    return result;
  }
}

const createSessionSource = () => {
  const listeners = new Map<'data' | 'exit' | 'pty ready', (data?: string) => void>();
  const session: SessionOutputSession = {
    batcher: null,
    pty: null,
    exit() {
      throw new Error('Representable split input must keep the session open');
    },
    on(event, listener) {
      listeners.set(event, listener);
    }
  };
  return {
    session,
    emitData: (data: string) => listeners.get('data')?.(data)
  };
};

const attachRecordingTerminal = (outputs: RecordingOutputRegistry) => {
  const terminalWrites: string[] = [];
  const terminal: OutputTerminal = {
    rows: 24,
    write(data, done) {
      terminalWrites.push(data);
      done();
    },
    refresh() {},
    onRender() {
      return {dispose() {}};
    }
  };
  // SAFETY: The presentation adapter only accesses style.opacity on this element.
  outputs.ensureSession(uid).attach(terminal, {style: {opacity: ''}} as HTMLElement);

  return terminalWrites;
};

const createOutputRoute = (rendererTransport: RendererTransportFixture) => {
  const acknowledgementCallbacks: Array<() => void> = [];
  const outputs = new RecordingOutputRegistry(
    () =>
      new TerminalOutput(noSchedule, {
        scheduleAcknowledgement: (callback) => acknowledgementCallbacks.push(callback)
      })
  );
  const acknowledgements: Array<{uid: string; bytes: number}> = [];
  const rejectedAcks: unknown[] = [];
  const rpcListeners = new Map<string, (payload: unknown) => void>();
  const router = new SessionOutputRouter(
    (data) => rendererTransport.emitToRenderer('session data', data),
    () => {},
    undefined,
    {
      recordRejectedIpc: (warning) => rejectedAcks.push(warning),
      beginSessionOutputBarrier: () => () => {}
    }
  );
  router.register({on: (event, listener) => rpcListeners.set(event, listener)});

  return {outputs, acknowledgementCallbacks, acknowledgements, rejectedAcks, rpcListeners, router};
};

const exerciseSplitPair = (
  forceFlushBetweenHalves: boolean,
  rendererTransport: RendererTransportFixture,
  addSessionData: typeof import('../../lib/actions/sessions').addSessionData
) => {
  const actionSet = createBootstrapActions();
  const actions = {
    ...actionSet,
    sessionActions: {...actionSet.sessionActions, addSessionData}
  };

  const {outputs, acknowledgementCallbacks, acknowledgements, rejectedAcks, rpcListeners, router} =
    createOutputRoute(rendererTransport);
  const reduxStore = createStore(
    (state = 0) => state,
    applyMiddleware(
      thunk,
      createWriteMiddleware({
        outputs,
        acknowledge: (sessionUid, bytes) => {
          acknowledgements.push({uid: sessionUid, bytes});
          rpcListeners.get('session output ack')?.({uid: sessionUid, bytes});
        },
        diagnostics: {
          reportPluginFailure: () => {},
          rejectOutputOffset: () => {},
          reportOffsetExhaustion: () => {}
        }
      }),
      effects
    )
  );
  type RendererStore = Parameters<typeof registerTransportListeners>[0]['store'];
  const store: RendererStore = {
    dispatch: (action: Parameters<RendererStore['dispatch']>[0]) => {
      // SAFETY: The actual Redux middleware chain handles the renderer action and thunk shapes.
      return reduxStore.dispatch(action as never);
    },
    getState: () => ({ui: {bellSound: null}, settingsTab: {isActive: false}})
  };
  const dispose = registerTransportListeners({
    actions,
    plugins,
    store,
    transport: rendererTransport,
    outputs,
    outputDiagnostics: {rejectOutputOffset: () => {}, reportOffsetExhaustion: () => {}, reportPluginFailure: () => {}}
  });

  const terminalWrites = attachRecordingTerminal(outputs);
  const frames: string[] = [];
  const source = createSessionSource();
  const batcher = new DataBatcher(
    uid,
    (frame) => {
      frames.push(frame);
      source.emitData(frame);
    },
    noSchedule
  );
  source.session.batcher = batcher;
  router.attach(uid, source.session);

  batcher.write(highSurrogate);
  if (forceFlushBetweenHalves) batcher.flush();
  batcher.write(lowSurrogate);
  batcher.flush();
  for (const callback of acknowledgementCallbacks) callback();

  dispose();
  router.closeAll();

  return {frames, terminalWrites, receivedOffsets: outputs.receivedOffsets, acknowledgements, rejectedAcks};
};

describe('PTY byte accounting main-to-renderer integration', () => {
  test('accounts for a split surrogate pair with unforced and forced batch flushes', async () => {
    const rendererTransport = new RendererTransportFixture();
    registerModuleMock('../../lib/transport/electron-ipc-transport', () => ({transport: rendererTransport}));
    const {addSessionData} = await import('../../lib/actions/sessions');
    const unforced = exerciseSplitPair(false, rendererTransport, addSessionData);
    const forced = exerciseSplitPair(true, rendererTransport, addSessionData);

    expect(unforced.frames).toEqual([uid + emoji]);
    expect(unforced.terminalWrites).toEqual([emoji]);
    expect(unforced.receivedOffsets).toEqual([4]);
    expect(unforced.acknowledgements).toEqual([{uid, bytes: 4}]);
    expect(unforced.rejectedAcks).toEqual([]);

    expect(forced.frames).toEqual([uid + highSurrogate, uid + lowSurrogate]);
    expect(forced.terminalWrites).toEqual([highSurrogate, lowSurrogate]);
    expect(forced.receivedOffsets).toEqual([3, 6]);
    expect(forced.acknowledgements).toEqual([{uid, bytes: 6}]);
    expect(forced.rejectedAcks).toEqual([]);
  });
});
