/**
 * @file Exercise the CLI pass selection and minimized window lifecycle.
 * Fake window-manager operations expose the ordering required by surfaces.ts without launching Electron.
 */
import {expect, test} from 'bun:test';
import type {ElectronApplication, Page} from 'playwright';
import {z} from 'zod';
import {selectPass} from '../replay/run';
import {hide} from '../replay/surfaces';
import {replayOptions} from '../replay/cli';

function replayArgs(...tail: string[]) {
  return ['bun', 'run.ts', 'unused-evidence', ...tail];
}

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

test('the CLI selects all supported modes and rejects unknown ones', () => {
  expect(replayOptions(replayArgs()).config.pass).toEqual({kind: 'visible'});
  expect(replayOptions(replayArgs('--soak')).config.pass).toEqual({kind: 'soak'});
  for (const mode of ['hidden', 'minimized', 'over-pool'] as const) {
    expect(replayOptions(replayArgs(mode)).config.pass).toEqual({kind: 'recovery', mode});
  }
  expect(() => replayOptions(replayArgs('bogus'))).toThrow('Unknown replay mode');
});

test('the border CLI keeps the backend, Chromium settings and stress count aligned', () => {
  const defaultBorder = replayOptions(replayArgs('border'));
  const domStress = replayOptions(replayArgs('border', 'dom', 'stress'));
  const webglStress = replayOptions(replayArgs('border', 'webgl', 'stress'));

  expect(defaultBorder.config.pass).toEqual({kind: 'border', passes: 1});
  expect(defaultBorder.launch.backend).toBe('webgl');
  expect(defaultBorder.launch.chromiumArgs).toEqual(['--use-angle=swiftshader']);
  expect(JSON.parse(defaultBorder.launch.seed).config.webGLRenderer).toBe(true);

  expect(domStress.config.pass).toEqual({kind: 'border', passes: 20});
  expect(domStress.launch.backend).toBe('dom');
  expect(domStress.launch.chromiumArgs).toEqual(['--disable-gpu']);
  expect(JSON.parse(domStress.launch.seed).config.webGLRenderer).toBe(false);

  expect(webglStress.config.pass).toEqual({kind: 'border', passes: 20});
  expect(() => replayOptions(replayArgs('border', 'unknown'))).toThrow();
  expect(selectPass('border', 7)).toEqual({kind: 'border', passes: 7});
});
