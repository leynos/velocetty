/** @file Exercise native clipboard paste under a private X server without touching the user's clipboard. */
import {test} from 'bun:test';
import {execFileSync} from 'node:child_process';
import {createIsolatedE2EEnvironment} from './electron-e2e-helpers';

const isolatedClipboardAvailable = process.env.RUN_E2E === '1' && process.platform === 'linux' && Bun.which('xvfb-run');
const powershellAvailable = isolatedClipboardAvailable && Bun.which('pwsh');

test.skipIf(!powershellAvailable)(
  'Electron delivers the copied file list literally to Bash and PowerShell',
  async () => {
    const profile = await createIsolatedE2EEnvironment();
    try {
      const args = [
        '-a',
        'timeout',
        '--kill-after=2s',
        '35s',
        'node_modules/electron/dist/electron',
        '--ozone-platform=x11'
      ];
      if (process.env.CI === 'true' || process.env.ELECTRON_DISABLE_SANDBOX === '1') args.push('--no-sandbox');
      execFileSync('xvfb-run', [...args, 'test/e2e/clipboard-pty.mjs'], {
        env: {...profile.env, ISOLATED_CLIPBOARD: '1'},
        timeout: 40_000
      });
    } finally {
      await profile.cleanup();
    }
  },
  45_000
);

test.skipIf(!isolatedClipboardAvailable)(
  'terminal quick edit resolves copied files through the main-process clipboard handler',
  () => {
    execFileSync('xvfb-run', ['-a', 'timeout', '--kill-after=2s', '50s', 'bun', 'test/e2e/clipboard-paste-ui.mjs'], {
      env: {...process.env, ISOLATED_CLIPBOARD: '1'},
      timeout: 55_000,
      stdio: 'inherit'
    });
  },
  60_000
);
