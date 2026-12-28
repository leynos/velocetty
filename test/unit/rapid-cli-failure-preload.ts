/** @file Replace the desktop ports in the rapid-cli subprocess so a failed trial needs no display. */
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
