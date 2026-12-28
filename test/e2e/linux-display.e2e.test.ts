/** @file Verify explicit X11 selection at the packaged Linux launcher boundary under Xvfb. */
import {expect, test} from 'bun:test';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createInterface} from 'node:readline';
import {z} from 'zod';
import {createIsolatedE2EEnvironment, resolveLaunchConfig} from './electron-e2e-helpers';

const linux = process.platform === 'linux' && process.env.RUN_E2E === '1' ? test : test.skip;
const measurement = z.strictObject({
  backend: z.literal('x11'),
  scale: z.number().positive(),
  zoom: z.number().positive(),
  dpr: z.number().positive()
});

linux(
  'the packaged launcher reports the explicit X11 backend and a mounted renderer',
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
