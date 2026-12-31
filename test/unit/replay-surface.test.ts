/**
 * @file Exercise the CLI pass selection and minimized window lifecycle.
 * Fake window-manager operations expose the ordering required by surfaces.ts without launching Electron.
 */
import {expect, test} from 'bun:test';
import type {ElectronApplication, Page} from 'playwright';
import {z} from 'zod';
import {hide} from '../replay/surfaces';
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

test.serial('the CLI selects all supported modes and rejects unknown ones', () => {
  const original = process.argv;
  try {
    process.argv = ['bun', 'run.ts', 'unused-evidence'];
    expect(replayOptions().config.pass).toEqual({kind: 'visible'});
    process.argv.push('--soak');
    expect(replayOptions().config.pass).toEqual({kind: 'soak'});
    for (const mode of ['hidden', 'minimized', 'over-pool'] as const) {
      process.argv = ['bun', 'run.ts', 'unused-evidence', mode];
      expect(replayOptions().config.pass).toEqual({kind: 'recovery', mode});
    }
    process.argv = ['bun', 'run.ts', 'unused-evidence', 'bogus'];
    expect(replayOptions).toThrow('Unknown replay mode');
  } finally {
    process.argv = original;
  }
});
