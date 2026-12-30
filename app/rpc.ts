/** @file Main-process RPC server wiring for renderer IPC. */
import {warnRenderer, type RendererWarning} from './renderer-warning';
import {validEvent} from './ipc/events';
import type {RendererDocumentOwner} from './renderer-requests';
import {EventEmitter} from 'node:events';

import {ipcMain} from 'electron';
import type {BrowserWindow} from 'electron';

import {v4 as uuidv4} from 'uuid';

import type {FilterNever, MainEvents, RendererEvents, TypedEmitter} from '@shared/types/common';

import type {E2EMarkerSink} from './config/e2e-marker-sink';
import {rendererConsoleErrorMarker} from './config/renderer-console-marker';
import {withPressToken} from './config/e2e-keymap-probe';
import {isObject, isString} from './utils/runtime-guards';

type RpcServerWindow = {
  readonly profileName: string;
  readonly isDestroyed: () => boolean;
  /**
   * Full-screen transitions the server forwards to the renderer.
   *
   * Narrowed from `BrowserWindow['on']` to the two events
   * `app/ui/window.ts` subscribes to: the inherited `this`-returning overloads
   * demand a whole `BrowserWindow` from every window double, which no test can
   * honestly supply.
   */
  on(event: 'enter-full-screen' | 'leave-full-screen', listener: () => void): void;
  readonly webContents: {
    on(event: 'did-finish-load', listener: () => void): void;
    on(
      event: 'console-message',
      listener: (details: Electron.Event<Electron.WebContentsConsoleMessageEventParams>) => void
    ): void;
    send(channel: string, ...args: unknown[]): void;
    removeAllListeners(): void;
  };
};

/** Main-process RPC server that routes renderer events over IPC. */
export class Server {
  emitter: TypedEmitter<MainEvents>;
  private readonly rawEmitter: EventEmitter;
  destroyed = false;
  win: RpcServerWindow;
  id!: string;

  constructor(
    win: RpcServerWindow,
    markerSink: E2EMarkerSink,
    private readonly ownsDocument: RendererDocumentOwner,
    private readonly warn: RendererWarning = warnRenderer
  ) {
    // eslint-disable-next-line unicorn/prefer-event-target -- `TypedEmitter` exposes EventEmitter's typed `on`, `once`, and removal contract.
    this.rawEmitter = new EventEmitter();
    this.emitter = this.rawEmitter;
    this.win = win;
    this.emit = this.emit.bind(this);

    if (this.destroyed) {
      return;
    }

    const uid = uuidv4();
    this.id = uid;

    ipcMain.on(uid, this.ipcListener);

    // The sink is injected by the composition root, so this module never reads
    // the environment: a launch outside the lane passes a sink that discards
    // every line, while a lane launch passes one that writes.
    //
    // we intentionally subscribe to `on` instead of `once`
    // to support reloading the window and re-initializing
    // the channel
    this.wc.on('did-finish-load', () => {
      markerSink('[e2e] renderer-ready');
      this.wc.send('init', uid, win.profileName);
    });

    this.wc.on('console-message', (details) => {
      const marker = rendererConsoleErrorMarker(details);
      if (marker !== null) {
        markerSink(marker);
      }
    });
  }

  get wc() {
    return this.win.webContents;
  }

  private emitMainEvent<U extends keyof MainEvents>(ev: U, data: MainEvents[U] | undefined) {
    if (data === undefined) {
      return this.rawEmitter.emit(ev);
    }

    return this.rawEmitter.emit(ev, data);
  }

  ipcListener = <U extends keyof MainEvents>(
    _event: Electron.IpcMainEvent,
    payload: {ev: U; data?: MainEvents[U]; pressToken?: unknown}
  ) => {
    if (!isObject(payload) || !isString(payload.ev)) {
      this.warn('window:event', 'invalid-event', _event.sender.id);
      return false;
    }
    const {ev, data, pressToken} = payload;
    if (_event.sender !== this.wc || !this.ownsDocument(_event)) {
      this.warn('window:event', 'unregistered-document', _event.sender.id);
      return false;
    }
    if (!validEvent(ev, data)) {
      this.warn('window:event', 'invalid-event', _event.sender.id);
      return false;
    }
    // Only the end-to-end lane's page wrapper tags a command, so the token is
    // absent for every message a real renderer sends. It is parsed here because
    // it arrives over IPC. Binding it around this synchronous dispatch is what
    // makes a command handler's marker name the press that sent *this* command;
    // a command whose message lands while a later press runs keeps its own
    // token instead of borrowing the later press's.
    const token = isString(pressToken) ? pressToken : undefined;
    return withPressToken(token, () => this.emitMainEvent(ev, data));
  };

  on = <U extends keyof MainEvents>(ev: U, fn: (arg0: MainEvents[U]) => void) => {
    this.emitter.on(ev, fn);
    return this;
  };

  once = <U extends keyof MainEvents>(ev: U, fn: (arg0: MainEvents[U]) => void) => {
    this.emitter.once(ev, fn);
    return this;
  };

  emit<U extends Exclude<keyof RendererEvents, FilterNever<RendererEvents>>>(ch: U): boolean;
  emit<U extends FilterNever<RendererEvents>>(ch: U, data: RendererEvents[U]): boolean;
  emit<U extends keyof RendererEvents>(ch: U, data?: RendererEvents[U]) {
    // This check is needed because data-batching can cause extra data to be
    // emitted after the window has already closed
    if (!this.win.isDestroyed()) {
      this.wc.send(this.id, {ch, data});
      return true;
    }
    return false;
  }

  destroy() {
    this.emitter.removeAllListeners();
    this.wc.removeAllListeners();
    if (this.id) {
      ipcMain.removeListener(this.id, this.ipcListener);
    } else {
      // mark for `genUid` in constructor
      this.destroyed = true;
    }
  }
}

const createRPC = (win: BrowserWindow, markerSink: E2EMarkerSink, ownsDocument: RendererDocumentOwner) => {
  return new Server(win, markerSink, ownsDocument);
};

export default createRPC;
