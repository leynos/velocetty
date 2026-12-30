/** @file Exercise the real profile lifecycle with a disposable Electron stand-in. */
import {access, readFile} from 'node:fs/promises';
import path from 'node:path';
import {expect, test} from 'bun:test';
import type {ElectronApplication} from 'playwright';
import {createIsolatedE2EEnvironment} from '../e2e/electron-e2e-helpers';
import {configuration, launch} from '../replay/hidpi/launch';

type ElectronLaunchOptions = NonNullable<Parameters<Parameters<typeof launch>[1]['launch']>[0]>;

test.each([
  'canvas',
  'dom'
] as const)('%s measurement closes Electron before removing its isolated profile', async (renderer) => {
  const profile = await createIsolatedE2EEnvironment();
  const events: string[] = [];
  // SAFETY: The failure path exercises only the application close method.
  const app = {
    close: async () => {
      await access(profile.tempHome);
      events.push('closed');
    }
  } as ElectronApplication;
  const ports = {
    createProfile: async () => profile,
    launch: async (options: ElectronLaunchOptions) => {
      expect(options.executablePath).toBe(path.resolve('node_modules/electron/dist/electron'));
      expect(options.args).toEqual(['--ozone-platform=x11', 'dist/app/e2e-entry.mjs']);
      expect(options.env).toMatchObject({...profile.env, LANG: 'C.UTF-8', RUN_E2E: '1'});
      const seeded = JSON.parse(await readFile(path.join(profile.velocettyConfigDir, 'config.json5'), 'utf8'));
      expect(seeded.config).toMatchObject({fontFamily: 'DejaVu Sans Mono', fontSize: 14, webGLRenderer: false});
      return app;
    }
  };
  const config = configuration(['out', 'x11', renderer], {});
  await expect(
    launch(config, ports, async (_app, home) => {
      expect(home).toBe(profile.tempHome);
      expect(config.renderer).toBe(renderer);
      events.push('measuring');
      throw new Error('capture failed');
    })
  ).rejects.toThrow('capture failed');
  expect(events).toEqual(['measuring', 'closed']);
  await expect(access(profile.tempHome)).rejects.toMatchObject({code: 'ENOENT'});
});

for (const [renderer, webGLRenderer] of [
  ['webgl', true],
  ['dom', false]
] as const) {
  test(`${renderer} launch seeds its renderer and forwards scale, font, and software options`, async () => {
    const profile = await createIsolatedE2EEnvironment();
    const events: string[] = [];
    // SAFETY: This stand-in exercises only launch's application close method.
    const app = {
      close: async () => {
        events.push('closed');
      }
    } as ElectronApplication;
    const config = configuration(['out', 'wayland', renderer], {
      HIDPI_EXECUTABLE: 'dist/velocetty',
      HIDPI_FORCE_SCALE: '2',
      HIDPI_SWIFTSHADER: '1',
      HIDPI_FONT: 'Adwaita Mono'
    });
    const ports = {
      createProfile: async () => profile,
      launch: async (options: ElectronLaunchOptions) => {
        expect(options.executablePath).toBe(path.join(process.cwd(), 'dist', 'velocetty'));
        expect(options.args).toEqual([
          '--ozone-platform=wayland',
          '--force-device-scale-factor=2',
          '--use-angle=swiftshader'
        ]);
        expect(options.env).toMatchObject({...profile.env, LANG: 'C.UTF-8', RUN_E2E: '1'});
        const seeded = JSON.parse(await readFile(path.join(profile.velocettyConfigDir, 'config.json5'), 'utf8'));
        expect(seeded.config).toMatchObject({fontFamily: 'Adwaita Mono', imageSupport: true, webGLRenderer});
        return app;
      }
    };

    await launch(config, ports, async (started, home, received) => {
      expect(started).toBe(app);
      expect(home).toBe(profile.tempHome);
      expect(received).toBe(config);
      expect(received.renderer).toBe(renderer);
      events.push('measured');
    });
    expect(events).toEqual(['measured', 'closed']);
    await expect(access(profile.tempHome)).rejects.toMatchObject({code: 'ENOENT'});
  });
}
