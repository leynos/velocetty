/** @file Exercise replay mode selection and window minimization without an Electron launch. */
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
    for (const mode of ['hidden', 'minimized', 'over-pool', '--soak'] as const) {
      process.argv = ['bun', 'run.ts', 'unused-evidence', mode];
      expect(replayOptions().config.mode).toBe(mode);
    }
    process.argv = ['bun', 'run.ts', 'unused-evidence', 'bogus'];
    expect(replayOptions).toThrow('Unknown replay mode');
  } finally {
    process.argv = original;
  }
});
