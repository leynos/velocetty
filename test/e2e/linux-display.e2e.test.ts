/** @file Verify explicit X11 selection at the packaged Linux launcher boundary under Xvfb. */
import {expect, test} from 'bun:test';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createInterface} from 'node:readline';
import {z} from 'zod';
import {_electron} from 'playwright';
import {createIsolatedE2EEnvironment, resolveLaunchConfig} from './electron-e2e-helpers';

const linux = process.platform === 'linux' && process.env.RUN_E2E === '1' ? test : test.skip;
const measurement = z.strictObject({
  backend: z.literal('x11'),
  scale: z.number().positive(),
  zoom: z.number().positive(),
  dpr: z.number().positive()
});

linux(
  'the packaged launcher reports the explicit X11 switch and display measurements',
  async () => {
    const {pathToBinary, launchArgs} = resolveLaunchConfig();
    const profile = await createIsolatedE2EEnvironment();
    const child = spawn(pathToBinary, [...launchArgs, '--ozone-platform=x11'], {
      env: {...profile.env, RUN_E2E: '1', VELOCETTY_DISPLAY_DIAGNOSTICS: '1'},
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 30_000,
      killSignal: 'SIGKILL'
    });
    const closed = once(child, 'close');
    const lines = createInterface({input: child.stdout});
    const prefix = '[velocetty-display] ';
    try {
      for await (const line of lines) {
        if (!line.startsWith(prefix)) continue;
        const result = measurement.parse(JSON.parse(line.slice(prefix.length)));
        expect(result.backend).toBe('x11');
        return;
      }
      throw new Error('No display diagnostic from the packaged application');
    } finally {
      lines.close();
      child.kill();
      try {
        await closed;
      } finally {
        await profile.cleanup();
      }
    }
  },
  40_000
);

// Keep the stdout check independent of Playwright, which may consume startup
// output before launch resolves. Verify the mounted terminal in a fresh profile.
linux(
  'the packaged X11 launcher mounts a visible terminal with a focusable input',
  async () => {
    const {pathToBinary, launchArgs} = resolveLaunchConfig();
    const profile = await createIsolatedE2EEnvironment();
    try {
      const app = await _electron.launch({
        executablePath: pathToBinary,
        args: [...launchArgs, '--ozone-platform=x11'],
        env: {...profile.env, RUN_E2E: '1', VELOCETTY_DISPLAY_DIAGNOSTICS: '1'},
        timeout: 20_000
      });
      try {
        const page = await app.firstWindow({timeout: 10_000});
        const terminal = page.locator('#mount .xterm');
        await terminal.locator('.xterm-screen').waitFor({state: 'visible', timeout: 10_000});
        await terminal.click({timeout: 5000});
        const input = terminal.locator('.xterm-helper-textarea');
        expect(await input.evaluate((node) => node === document.activeElement)).toBe(true);
      } finally {
        await app.close();
      }
    } finally {
      await profile.cleanup();
    }
  },
  55_000
);
