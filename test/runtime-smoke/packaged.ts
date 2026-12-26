/** @file Check packaged Linux startup, shell size propagation and exit against a staged executable. */
import path from 'node:path';
import {_electron} from 'playwright';
import {createIsolatedE2EEnvironment, waitForRendererReady} from '../e2e/electron-e2e-helpers';
import {waitForCondition} from '../e2e/terminal-restore-probe';

const executablePath = process.argv[2];
if (!executablePath) throw new Error('Pass the absolute path of the unpacked executable');
const profile = await createIsolatedE2EEnvironment();
try {
  await profile.seedFile({
    configDir: profile.velocettyConfigDir,
    fileName: 'config.json5',
    contents: JSON.stringify({
      config: {shell: '/bin/bash', shellArgs: ['--noprofile', '--norc']},
      plugins: [],
      localPlugins: []
    })
  });
  const app = await _electron.launch({
    executablePath,
    args: ['--no-sandbox', '--disable-gpu'],
    env: {...profile.env, SHELL: '/bin/bash', RUN_E2E: '1'}
  });
  try {
    const page = await app.firstWindow();
    await waitForRendererReady(page, 45_000);
    await page.locator('.xterm').first().click();
    const size = async (name: string) => {
      await page.keyboard.insertText('stty size > "$HOME/' + name + '"');
      await page.keyboard.press('Enter');
      const file = Bun.file(path.join(profile.tempHome, name));
      await waitForCondition(
        async () => {
          if (!(await file.exists())) return false;
          const content = await file.text();
          return content.length > 0;
        },
        30_000,
        'Missing shell dimensions'
      );
      const text = await file.text();
      return text.trim();
    };
    const before = await size('initial');
    await app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows()[0]?.setSize(650, 400));
    await page.waitForTimeout(1000);
    const after = await size('resized');
    if (before === after) throw new Error('Shell size did not change');
    console.log(before, after);
    const closed = page.waitForEvent('close', {timeout: 15_000});
    await page.keyboard.insertText('exit');
    await page.keyboard.press('Enter');
    await closed;
    console.log('Shell exited');
  } finally {
    await app.close();
  }
} finally {
  await profile.cleanup();
}
