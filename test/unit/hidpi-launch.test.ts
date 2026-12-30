/** @file Exercise the real profile lifecycle with a disposable Electron stand-in. */
import {access, readFile} from 'node:fs/promises';
import {expect, test} from 'bun:test';
import type {ElectronApplication} from 'playwright';
import {createIsolatedE2EEnvironment} from '../e2e/electron-e2e-helpers';
import {configuration, launch} from '../replay/hidpi/launch';

test.each([
  'canvas',
  'dom'
])('%s measurement closes Electron before removing its isolated profile', async (renderer) => {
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
  const config = configuration(['out', 'x11', renderer], {});
  await expect(
    launch(config, ports, async (_app, home) => {
      expect(home).toBe(profile.tempHome);
      const seeded = await readFile(`${profile.velocettyConfigDir}/config.json5`, 'utf8');
      expect(JSON.parse(seeded)).toMatchObject({config: {webGLRenderer: false}});
      expect(config.renderer).toBe(renderer);
      events.push('measuring');
      throw new Error('capture failed');
    })
  ).rejects.toThrow('capture failed');
  expect(events).toEqual(['measuring', 'closed']);
  await expect(access(profile.tempHome)).rejects.toMatchObject({code: 'ENOENT'});
});
