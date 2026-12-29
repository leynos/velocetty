/**
 * @file Exercise the CLI pass selection and minimized window lifecycle.
 * Fake window-manager operations expose the ordering required by surfaces.ts without launching Electron.
 */
import {expect, test} from 'bun:test';
import type {ElectronApplication, Page} from 'playwright';
import {z} from 'zod';
import {hide} from '../replay/surfaces';
import domPictures from '../replay/pictures-dom.json';
import webglPictures from '../replay/pictures-6.0.json';
import original from '../replay/baseline.json';
import {checkpointPictures} from '../replay/visible-verdict';
import {replayOptions} from '../replay/cli';

test('the minimized pass waits for the window manager before exposing restore', async () => {
  const operations: string[] = [];
  let minimized = false;
  const window = {
    minimize() {
      operations.push('minimize');
      minimized = true;
    },
    restore() {
      operations.push('restore');
      minimized = false;
    },
    isMinimized() {
      operations.push('read');
      return minimized;
    }
  };
  const electron = {BrowserWindow: {getAllWindows: () => [window]}};
  const app = z
    .custom<ElectronApplication>((value) => z.object({evaluate: z.function()}).safeParse(value).success)
    .parse({evaluate: async <T>(query: (api: typeof electron) => T) => query(electron)});
  const page = z.custom<Page>((value) => value instanceof Object).parse({});
  const restore = await hide(page, app, 'minimized');
  expect(operations).toEqual(['minimize', 'read']);
  await restore();
  expect(window.isMinimized()).toBe(false);
  expect(operations).toEqual(['minimize', 'read', 'restore', 'read']);
});

const options = (...args: string[]) => replayOptions(['unused-evidence', ...args]);

test('the CLI selects all supported modes and rejects unknown ones', () => {
  expect(options().config.pass).toEqual({kind: 'visible'});
  expect(options('--soak').config.pass).toEqual({kind: 'soak'});
  expect(options('loss', 'webgl').config.pass).toEqual({kind: 'loss'});
  for (const mode of ['hidden', 'minimized', 'over-pool'] as const) {
    expect(options(mode, 'webgl').config.pass).toEqual({kind: 'recovery', mode});
  }
  expect(() => options('bogus')).toThrow('Unknown replay mode');
  for (const args of [
    ['loss', 'dom'],
    ['hidden', 'dom'],
    ['trace', 'bogus'],
    ['trace', 'dom', 'extra']
  ]) {
    expect(() => options(...args)).toThrow('Expected webgl or trace dom');
  }
});

for (const args of [['trace', 'dom'], ['trace', 'webgl'], ['trace'], []]) {
  test(`the ${args.join(' ') || 'default'} pass pairs the launch renderer with its own pictures and shared cells`, () => {
    const {launch, config, ports} = replayOptions(['unused-evidence', ...args]);
    const webgl = args[1] !== 'dom';
    expect(config.pass).toEqual({kind: 'visible'});
    expect(JSON.parse(launch.seed)).toMatchObject({config: {webGLRenderer: webgl}});
    const {baseline} = ports.visible.references;
    expect(baseline.map(({id, signature}) => [id, signature.cells])).toEqual(
      original.map(({id, signature}) => [id, signature.cells])
    );
    const frames: readonly {id: string; picture: string; hiddenCursorPicture?: string}[] = webgl
      ? webglPictures
      : domPictures;
    for (const frame of frames) {
      const hidden = frame.hiddenCursorPicture;
      expect(checkpointPictures(frame.id, baseline)).toEqual(hidden ? [frame.picture, hidden] : [frame.picture]);
    }
  });
}
