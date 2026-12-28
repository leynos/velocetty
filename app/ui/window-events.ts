/** @file Connect window geometry, activation and local session requests to Electron.
 * window.ts uses windowLifecycle and registerWindowGeometry for activation and native controls.
 * window-sessions uses registerLocalSessions to report rejected local requests.
 */
import type {BrowserWindow} from 'electron';
import type {MainEvents, RendererEvents, sessionExtraOptions} from '@shared/types/common';
import type createRPC from '../rpc';
import {InvalidSessionExtraOptionsError} from './session-options';

type WindowEvents = Pick<ReturnType<typeof createRPC>, 'emit'> & {
  on: <Event extends keyof MainEvents>(event: Event, listener: (payload: MainEvents[Event]) => void) => void;
};

type Lifecycle<Window> = Readonly<{
  updateBackgroundColor: () => void;
  fetchNotifications: (window: Window) => void;
  updater: (window: Window) => void;
  isDev: boolean;
}>;

/** Example: the init handler shows the window before delivery and checks for updates afterwards. */
export function windowLifecycle<Window extends Pick<BrowserWindow, 'show'>>(window: Window, ports: Lifecycle<Window>) {
  return {
    beforeDelivery() {
      window.show();
      ports.updateBackgroundColor();
    },
    afterDelivery() {
      ports.fetchNotifications(window);
      if (!ports.isDev) ports.updater(window);
    }
  };
}

/** Example: a rejected local session request notifies the window without starting a PTY. */
export function registerLocalSessions(
  rpc: {
    on(event: 'new', create: (options: MainEvents['new']) => void): void;
    emit(event: 'add notification', payload: RendererEvents['add notification']): void;
  },
  create: (options: sessionExtraOptions) => void
) {
  function add(options: sessionExtraOptions) {
    try {
      create(options);
    } catch (error) {
      if (!(error instanceof InvalidSessionExtraOptionsError)) throw error;
      rpc.emit('add notification', {text: `Unable to create session: ${error.message}`, url: '', dismissable: true});
    }
  }
  rpc.on('new', add);
  return add;
}

/** Example: maximizing from the title bar publishes the new maximized state to the renderer. */
export function registerWindowGeometry(window: BrowserWindow, rpc: WindowEvents) {
  rpc.on('unmaximize', () => window.unmaximize());
  rpc.on('maximize', () => window.maximize());
  rpc.on('minimize', () => window.minimize());
  window.on('enter-full-screen', () => rpc.emit('enter full screen'));
  window.on('leave-full-screen', () => rpc.emit('leave full screen'));

  // Keep focus order across window closures.
  const updateFocusTime = () => {
    window.focusTime = process.uptime();
  };

  window.on('focus', updateFocusTime);

  // Opening from the dock can omit the initial focus event (#583).
  updateFocusTime();

  // Windows title bar gestures can restore a window without a button click.
  const onGeometryChange = () => rpc.emit('windowGeometry change', {isMaximized: window.isMaximized()});
  window.on('maximize', onGeometryChange);
  window.on('unmaximize', onGeometryChange);
  window.on('minimize', onGeometryChange);
  window.on('restore', onGeometryChange);

  window.on('move', () => {
    const position = window.getPosition();
    rpc.emit('move', {bounds: {x: position[0], y: position[1]}});
  });
}
