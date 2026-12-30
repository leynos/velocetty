/**
 * @file Verify the installed Linux shell and PTY before changing xterm for #318.
 * Launch the unpacked executable with a fresh profile from electron-e2e-helpers,
 * compare stty with the mounted grid observed by terminal-restore-probe before
 * and after a native resize, and confirm that exiting Bash closes the window.
 */
import path from 'node:path';
import {_electron} from 'playwright';
import {createIsolatedE2EEnvironment, waitForRendererReady} from '../e2e/electron-e2e-helpers';
import {installTerminalObserver, waitForCondition} from '../e2e/terminal-restore-probe';

import {markStage} from './packaged-progress';
import {readPtySize} from './packaged-size';

markStage('launch');
const executablePath = process.argv[2];
if (!executablePath) throw new Error('Pass the absolute path of the unpacked executable');
const profile = await createIsolatedE2EEnvironment();
try {
  await profile.seedFile({
    configDir: profile.velocettyConfigDir,
    fileName: 'config.json5',
    contents: JSON.stringify({
      config: {shell: '/bin/bash', env: {PS1: 'PTY-READY> '}, shellArgs: ['--noprofile', '--norc']},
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
    markStage('renderer');
    const page = await app.firstWindow();
    await waitForRendererReady(page, 45_000);
    await installTerminalObserver(page);
    markStage('prompt');
    // The surface mounts before Bash accepts input. Wait for its first prompt.
    await page.waitForFunction(
      () => {
        const buffer = globalThis.__velocettyRestoreCapture?.terminal.buffer.active;
        if (!buffer) return false;
        for (let line = buffer.length - 1; line >= 0; line -= 1) {
          if (buffer.getLine(line)?.translateToString(true).trim() === 'PTY-READY>') return true;
        }
        return false;
      },
      undefined,
      {timeout: 30_000}
    );
    await page.locator('.xterm').first().click();
    const grid = () =>
      page.evaluate(() => {
        const term = globalThis.__velocettyRestoreCapture?.terminal;
        if (!term) throw new Error('Missing terminal observer');
        return `${term.rows} ${term.cols}`;
      });
    const size = async (name: 'initial' | 'resized') => {
      await page.keyboard.insertText(`stty size > "$HOME/${name}"`);
      await page.keyboard.press('Enter');
      return readPtySize(path.join(profile.tempHome, name), waitForCondition);
    };
    markStage('initial stty');
    const before = await size('initial');
    if (before !== (await grid())) throw new Error('Initial PTY and terminal dimensions disagree');
    markStage('native resize');
    await app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows()[0]?.setSize(650, 400));
    await waitForCondition(async () => (await grid()) !== before, 15_000, 'Terminal grid did not resize');
    markStage('resized stty');
    const after = await size('resized');
    if (after === before || after !== (await grid())) throw new Error('Resized PTY and terminal dimensions disagree');
    markStage('exit');
    const closed = page.waitForEvent('close', {timeout: 15_000});
    await page.keyboard.insertText('exit');
    await page.keyboard.press('Enter');
    await closed;
    console.log('Shell exited');
    markStage('cleanup');
  } finally {
    await app.close();
  }
} finally {
  await profile.cleanup();
}
