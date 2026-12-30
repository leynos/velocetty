/** @file Check About diagnostics aggregate capacity waits from active panes. */
import {realpathSync} from 'node:fs';
import {createRequire} from 'node:module';
import {afterAll, afterEach, expect, mock, test} from 'bun:test';
import type {MessageBoxOptions} from 'electron';

import {registerModuleMock} from '../testUtils/mock-module';
import {asRendererUid} from '@shared/types/common';
import type {RendererRuntimeMetrics} from '@shared/types/common';
import {
  getAggregatedRendererRuntimeMetrics,
  resetRendererTracking,
  setRendererRuntimeMetrics,
  unsetRendererType
} from '../../app/utils/renderer-utils';

const emptyLatency = {sampleCount: 0, totalMs: 0, maxMs: 0, lastMs: 0};
const emptyFrameTiming = {...emptyLatency, longFrameCount: 0, longFrameThresholdMs: 16};

function metrics(deferredWebGLRetries: number): RendererRuntimeMetrics {
  return {
    inputKeydownToSend: emptyLatency,
    frameTiming: emptyFrameTiming,
    deferredWebGLRetries,
    reportIntervalMs: 1000,
    updatedAtMs: 1
  };
}

const showMessageBox = mock(async (_options: MessageBoxOptions) => ({response: 0}));
const appRequire = createRequire(new URL('../../app/menus/menu.ts', import.meta.url));
registerModuleMock(realpathSync(appRequire.resolve('electron')), () => ({
  app: {name: 'Velocetty', getVersion: () => '1.0.0'},
  dialog: {showMessageBox},
  BrowserWindow: {},
  Menu: {},
  shell: {},
  clipboard: {},
  nativeImage: {createFromPath: () => null}
}));
registerModuleMock('../../app/config', () => ({getConfig: () => ({profiles: []}), getPlugins: () => []}));
registerModuleMock('../../app/config/paths', () => ({icon: 'test-icon'}));
registerModuleMock('../../app/plugins', () => ({getDecoratedKeymaps: () => ({})}));
afterAll(() => mock.restore());
afterEach(resetRendererTracking);

test('About diagnostics sum active panes and drop an unmounted pane', async () => {
  const {createMenu} = await import('../../app/menus/menu');
  const menu = createMenu(
    () => [],
    () => {}
  );
  const about = menu
    .flatMap(({submenu}) => (Array.isArray(submenu) ? submenu : []))
    .find((item) => item.label?.startsWith('About '));
  if (!about?.click) throw new Error('Missing About menu action');

  const first = asRendererUid('first');
  const second = asRendererUid('second');
  setRendererRuntimeMetrics(first, metrics(2));
  setRendererRuntimeMetrics(second, metrics(3));
  expect(getAggregatedRendererRuntimeMetrics().deferredWebGLRetries).toBe(5);

  // Reopen the same menu to check it reads the live counts on each click.
  Reflect.apply(about.click, about, []);
  expect(showMessageBox.mock.calls[0]?.[0].detail).toMatch(/^Deferred WebGL retries: 5$/m);

  unsetRendererType(first);
  expect(getAggregatedRendererRuntimeMetrics().deferredWebGLRetries).toBe(3);
  Reflect.apply(about.click, about, []);
  expect(showMessageBox).toHaveBeenCalledTimes(2);
  expect(showMessageBox.mock.calls[1]?.[0].detail).toMatch(/^Deferred WebGL retries: 3$/m);
});
