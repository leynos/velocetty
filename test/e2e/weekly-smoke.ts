/** @file Run one shell command through the installed weekly package in a fresh profile. */
import path from 'node:path';
import {_electron} from 'playwright';
import {createIsolatedE2EEnvironment, waitForRendererReady} from './electron-e2e-helpers';
import {waitForCondition} from './terminal-restore-probe';

const executablePath = process.argv[2];
if (!executablePath || !path.isAbsolute(executablePath)) throw new Error('Supply an installed executable');
const profile = await createIsolatedE2EEnvironment();
const windows = process.platform === 'win32';
const shell = windows
  ? {shell: 'cmd.exe', shellArgs: ['/d', '/k', String.raw`echo started > "%USERPROFILE%\weekly-started"`]}
  : {
      shell: '/bin/bash',
      shellArgs: [
        '--noprofile',
        '--norc',
        '-c',
        'echo started > "$HOME/weekly-started" && exec /bin/bash --noprofile --norc -i'
      ]
    };
try {
  await profile.seedFile({
    configDir: profile.velocettyConfigDir,
    fileName: 'config.json5',
    contents: JSON.stringify({config: shell, plugins: [], localPlugins: []})
  });
  const app = await _electron.launch({executablePath, args: ['--disable-gpu'], env: {...profile.env, RUN_E2E: '1'}});
  try {
    const page = await app.firstWindow({timeout: 60_000});
    await waitForRendererReady(page, 45_000);
    const started = Bun.file(path.join(profile.tempHome, 'weekly-started'));
    await waitForCondition(() => started.exists(), 45_000, 'No PTY startup marker');
    await page.locator('.xterm').first().click();
    const proof = Bun.file(path.join(profile.tempHome, 'weekly-ok'));
    const destination = windows ? String.raw`"%USERPROFILE%\weekly-ok"` : '"$HOME/weekly-ok"';
    await page.keyboard.insertText('echo ready > ' + destination);
    await page.keyboard.press('Enter');
    await waitForCondition(
      async () => {
        if (!(await proof.exists())) return false;
        const result = await proof.text();
        return result.trim() === 'ready';
      },
      30_000,
      'No shell response'
    );
    const closed = page.waitForEvent('close', {timeout: 30_000});
    await page.keyboard.insertText('exit');
    await page.keyboard.press('Enter');
    await closed;
  } finally {
    await app.close();
  }
} finally {
  await profile.cleanup();
}
