/** @file Exercise the same activation callbacks and geometry listeners used by newWindow.
 * The suite exercises session-options and window-events.
 */
import {EventEmitter} from 'node:events';
import {expect, test} from 'bun:test';
import type {BrowserWindow} from 'electron';
import {parseSessionExtraOptions} from '../../app/ui/session-options';
import {registerLocalSessions, registerWindowGeometry, windowLifecycle} from '../../app/ui/window-events';

for (const isDev of [false, true]) {
  test(`activation shows and colours the window before delivery (development: ${isDev})`, () => {
    const events: string[] = [];
    const window = {show: () => events.push('show')};
    const lifecycle = windowLifecycle(window, {
      isDev,
      updateBackgroundColor: () => events.push('background'),
      fetchNotifications: (target) => {
        expect(target).toBe(window);
        events.push('notifications');
      },
      updater: (target) => {
        expect(target).toBe(window);
        events.push('update');
      }
    });
    lifecycle.beforeDelivery();
    events.push('deliver');
    lifecycle.afterDelivery();
    expect(events).toEqual(['show', 'background', 'deliver', 'notifications', ...(isDev ? [] : ['update'])]);
  });
}

// oxlint-disable-next-line unicorn/prefer-event-target -- Electron uses positional EventEmitter arguments.
class WindowEvents extends EventEmitter {
  isMaximized = () => this.maximized;
  maximized = false;
  getPosition = () => [14, 22];
}

function surface() {
  const window = new WindowEvents();
  const transport = new WindowEvents();
  const rpc = transport;
  return {window, rpc, transport};
}

test('a malformed new request notifies the user without creating a session', () => {
  const {rpc, transport} = surface();
  const notices: unknown[] = [];
  const created: string[] = [];
  transport.on('add notification', (notice) => notices.push(notice));
  registerLocalSessions(rpc, (input) => {
    const parsed = parseSessionExtraOptions(input);
    created.push(parsed.cwd ?? '');
  });
  transport.emit('new', {unrecognized: true});
  expect(created).toEqual([]);
  expect(notices).toEqual([
    {
      text: 'Unable to create session: Session option "unrecognized" is not supported.',
      url: '',
      dismissable: true
    }
  ]);
  transport.emit('new', {cwd: '/example'});
  expect(created).toEqual(['/example']);
});

test('title bar gestures forward maximize, minimize and move state to the renderer', () => {
  const {window, rpc, transport} = surface();
  const events: unknown[] = [];
  transport.on('windowGeometry change', (event) => events.push(event));
  transport.on('move', (event) => events.push(event));
  // SAFETY: The geometry listeners below read only the two queries implemented by WindowEvents.
  registerWindowGeometry(window as WindowEvents & BrowserWindow, rpc);
  window.maximized = true;
  window.emit('maximize');
  window.maximized = false;
  window.emit('minimize');
  window.emit('move');
  expect(events).toEqual([{isMaximized: true}, {isMaximized: false}, {bounds: {x: 14, y: 22}}]);
});

test('renderer controls operate on the bound native window', () => {
  const {window, rpc} = surface();
  const calls: string[] = [];
  const controls = Object.assign(window, {
    maximize: () => calls.push('maximize'),
    unmaximize: () => calls.push('unmaximize'),
    minimize: () => calls.push('minimize')
  });
  // SAFETY: Only the three native controls supplied above are called by these events.
  registerWindowGeometry(controls as typeof controls & BrowserWindow, rpc);
  for (const command of ['maximize', 'unmaximize', 'minimize']) rpc.emit(command);
  expect(calls).toEqual(['maximize', 'unmaximize', 'minimize']);
});
