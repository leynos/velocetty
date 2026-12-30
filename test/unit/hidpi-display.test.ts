/**
 * @file Exercise the Linux backend, renderer and launch decisions without opening a window.
 * Model streamed protocol evidence and distinguish failed lookups from foreign windows.
 */
import {expect, test} from 'bun:test';
import {PassThrough} from 'node:stream';
import {backendFor, observeWayland, rendererFor, xOwnership} from '../replay/hidpi/display';
import {configuration} from '../replay/hidpi/launch';
import {controlDecision} from '../replay/hidpi/decision';

test('only one positive backend signal identifies the compositor', () => {
  for (const [state, absent, present] of [
    ['owned', 'x11', 'unconfirmed'],
    ['foreign', 'unconfirmed', 'wayland'],
    ['unavailable', 'unconfirmed', 'unconfirmed']
  ] as const) {
    expect(backendFor(state, false)).toBe(absent);
    expect(backendFor(state, true)).toBe(present);
  }
});

test('failed owner lookup retains its cause and cannot attest Wayland', async () => {
  const failure = new Error('xprop unavailable');
  const result = await xOwnership(1, 15, async () => {
    throw failure;
  });
  expect(result).toEqual({kind: 'unavailable', cause: failure});
  const missing = await xOwnership(1, 15, async () => 'no property');
  expect(missing.kind).toBe('unavailable');
  for (const pid of [15, 16]) {
    const owner = await xOwnership(1, 15, async () => `_NET_WM_PID(CARDINAL) = ${pid}\n`);
    expect(owner.kind).toBe(pid === 15 ? 'owned' : 'foreign');
  }
});

test('renderer evidence distinguishes Canvas from ambiguous buffer counts', () => {
  expect(rendererFor(0, false, true)).toBe('dom');
  expect(rendererFor(0, true, true)).toBe('canvas');
  expect(rendererFor(1, false, true)).toBe('webgl');
  expect(rendererFor(2, false, true)).toBe('unconfirmed');
  for (const layer of [true, false]) {
    expect(rendererFor(1, layer)).toBe('webgl');
    expect(rendererFor(2, layer)).toBe('unconfirmed');
    expect(rendererFor(0, layer)).toBe(layer ? 'canvas' : 'unconfirmed');
  }
});

test('the protocol reader retains bounded facts across partial lines and detaches', () => {
  const input = new PassThrough();
  const listener = observeWayland(input);
  input.write('wl_registry@2.global(3, "wl_output", 4)\nxdg_toplevel@3.set_title("private")\nwl_surface@3.set_buffer_');
  input.write('scale(2)\nwl_surface#3.attach(wl_buffer#2, 0, 0)\n');
  listener.dispose();
  input.end('wl_output#6.scale(1)\n');
  expect(listener.read()).toEqual({attached: true, scales: [2], protocols: ['wl_output v4']});
  expect(input.listenerCount('data')).toBe(0);
});

test('synthetic launch overrides require supported scales and an explicit backend', () => {
  expect(configuration(['out', 'default', 'canvas'], {}).args).toEqual(['dist/app/e2e-entry.mjs']);
  const env = {HIDPI_FORCE_SCALE: '2', HIDPI_EXECUTABLE: 'hyper'};
  expect(configuration(['out', 'wayland', 'webgl'], env).args).toEqual([
    '--ozone-platform=wayland',
    '--force-device-scale-factor=2'
  ]);
  expect(() => configuration(['out', 'wayland', 'webgl'], {HIDPI_FORCE_SCALE: '3'})).toThrow('synthetic');
  expect(() => configuration(['out', 'invalid', 'webgl'], {})).toThrow('Expected');
});

test('an enlargement must exceed the largest repeated-frame deviation', () => {
  expect(controlDecision([2, 4, 1], {changed: 4, mixed: 6, bands: [5, 5, 5, 0]})).toEqual({
    tolerance: 4,
    control: {changed: 4, rejected: false}
  });
  expect(controlDecision([4, 1], {changed: 5, mixed: 6, bands: [5, 5, 5, 0]}).control?.rejected).toBe(true);
  expect(controlDecision([4, 1], null).control).toBeNull();
  expect(() => controlDecision([], null)).toThrow('Missing');
});

test('the enlargement control requires both kinds of change to exceed noise', () => {
  for (const mixed of [3, 4, 5]) {
    expect(controlDecision([4, 1], {changed: 9, mixed, bands: [5, 5, 5, 0]}).control?.rejected).toBe(mixed > 4);
  }
});

test('a zero native handle cannot belong to the application on X11', async () => {
  const calls: number[] = [];
  expect(
    await xOwnership(0, 15, async (id) => {
      calls.push(id);
      return '_NET_WM_PID(CARDINAL) = 15';
    })
  ).toEqual({kind: 'foreign'});
  expect(calls).toEqual([]);
});

test('the matched font control keeps the original baseline separate', () => {
  const args = ['out', 'x11', 'canvas'];
  expect(configuration(args, {}).fontFamily).toBe('DejaVu Sans Mono');
  expect(configuration(args, {HIDPI_FONT: 'Adwaita Mono'}).fontFamily).toBe('Adwaita Mono');
  expect(() => configuration(args, {HIDPI_FONT: 'unexpected'})).toThrow();
});

const decide = (count: number) =>
  controlDecision([4, 1], {changed: 9, mixed: 9, bands: [count, count, count, 0]}).control?.rejected;

test('three bands must strictly exceed the measured tolerance and floor', () => {
  expect(decide(4)).toBe(false);
  expect(decide(5)).toBe(true);
});
