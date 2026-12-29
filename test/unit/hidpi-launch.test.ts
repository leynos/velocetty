/** @file Exercise the real profile lifecycle with a disposable Electron stand-in. */
import {access} from 'node:fs/promises';
import {expect, test} from 'bun:test';
import type {ElectronApplication} from 'playwright';
import {createIsolatedE2EEnvironment} from '../e2e/electron-e2e-helpers';
import {configuration, launch} from '../replay/hidpi/launch';

test('measurement failure closes Electron before removing its isolated profile', async () => {
  const profile = await createIsolatedE2EEnvironment();
  const events: string[] = [];
  // SAFETY: The failure path exercises only the application close method.
  const app = {
    close: async () => {
      await access(profile.tempHome);
      events.push('closed');
    }
  } as ElectronApplication;
  const ports = {createProfile: async () => profile, launch: async () => app};
  const config = configuration(['out', 'x11', 'canvas'], {});
  await expect(
    launch(config, ports, async (_app, home) => {
      expect(home).toBe(profile.tempHome);
      events.push('measuring');
      throw new Error('capture failed');
    })
  ).rejects.toThrow('capture failed');
  expect(events).toEqual(['measuring', 'closed']);
  await expect(access(profile.tempHome)).rejects.toMatchObject({code: 'ENOENT'});
});

const trialArgs = (env: Record<string, string | undefined>) => configuration(['out', 'x11', 'dom'], env).args;

test('only synthetic CI launches inherit the Linux test sandbox policy', () => {
  const synthetic = {CI: 'true', HIDPI_E2E: '1'};
  expect(trialArgs(synthetic)).toContain('--no-sandbox');
  for (const env of [{CI: 'true'}, {HIDPI_E2E: '1'}, {...synthetic, HIDPI_EXECUTABLE: 'hyper'}]) {
    expect(trialArgs(env)).not.toContain('--no-sandbox');
  }
});
