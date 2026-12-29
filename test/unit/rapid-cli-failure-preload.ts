/**
 * @file Preload a controlled failure into the `rapid-cli.ts` subprocess test.
 * `runtime-rapid-recipes.test.ts` uses this Bun preload to stub Playwright and
 * reject `runRapidReplay`, proving CLI failure handling without launching
 * Electron or requiring a display.
 */
import {mock} from 'bun:test';

await mock.module('playwright', () => ({
  _electron: {launch: async () => ({close: async () => {}})}
}));
await mock.module('../e2e/electron-e2e-helpers', () => ({
  createIsolatedE2EEnvironment: async () => ({
    env: {},
    seedFile: async () => {},
    cleanup: async () => {}
  })
}));
await mock.module('../runtime-smoke/rapid-run', () => ({
  runRapidReplay: async () => {
    throw new Error('Injected rapid trial rejection');
  }
}));
