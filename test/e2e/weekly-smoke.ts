/** @file Run one shell command through the installed weekly package in a fresh profile. */
import path from 'node:path';
import {_electron} from 'playwright';
import {createIsolatedE2EEnvironment, waitForRendererReady} from './electron-e2e-helpers';
import {waitForCondition} from './terminal-restore-probe';
import {writeWindowsPtyStartup} from './weekly-smoke-windows';

type SmokePhase =
  | 'profile-setup'
  | 'seed-config'
  | 'launch'
  | 'renderer-ready'
  | 'startup-pty'
  | 'interactive-pty'
  | 'window-close'
  | 'app-close'
  | 'profile-cleanup';

const executablePath = process.argv[2];
if (!executablePath || !path.isAbsolute(executablePath)) throw new Error('Supply an installed executable');

let phase: SmokePhase = 'profile-setup';
let failedPhase: SmokePhase | undefined;
let closeApp: (() => Promise<void>) | undefined;
let profile: Awaited<ReturnType<typeof createIsolatedE2EEnvironment>> | undefined;
const progress = {
  rendererReady: false,
  startupMarkerFound: false,
  interactiveProofFound: false,
  windowClosed: false,
  rendererPageErrors: 0
};

try {
  profile = await createIsolatedE2EEnvironment();
  const windows = process.platform === 'win32';
  phase = 'seed-config';
  const windowsStartup = windows ? await writeWindowsPtyStartup(profile.tempHome) : undefined;
  const shell = windowsStartup
    ? {shell: windowsStartup.shell, shellArgs: [...windowsStartup.shellArgs]}
    : {
        shell: '/bin/bash',
        shellArgs: [
          '--noprofile',
          '--norc',
          '-c',
          'echo started > "$HOME/weekly-started" && exec /bin/bash --noprofile --norc -i'
        ]
      };
  await profile.seedFile({
    configDir: profile.velocettyConfigDir,
    fileName: 'config.json5',
    contents: JSON.stringify({config: shell, plugins: [], localPlugins: []})
  });

  phase = 'launch';
  const app = await _electron.launch({
    executablePath,
    args: ['--disable-gpu'],
    env: {...profile.env, RUN_E2E: '1'}
  });
  closeApp = () => app.close();
  const page = await app.firstWindow({timeout: 60_000});
  page.on('pageerror', () => {
    progress.rendererPageErrors = Math.min(progress.rendererPageErrors + 1, 99);
  });

  phase = 'renderer-ready';
  await waitForRendererReady(page, 45_000);
  progress.rendererReady = true;

  phase = 'startup-pty';
  const startedPath = windowsStartup?.markerPath ?? path.join(profile.tempHome, 'weekly-started');
  const started = Bun.file(startedPath);
  await waitForCondition(() => started.exists(), 45_000, 'No PTY startup marker');
  progress.startupMarkerFound = true;

  phase = 'interactive-pty';
  await page.locator('.xterm').first().click();
  const proof = Bun.file(path.join(profile.tempHome, 'weekly-ok'));
  // The Windows startup script selects the disposable directory independently
  // of the account profile that cmd.exe inherits from the runner.
  const destination = windows ? 'weekly-ok' : '"$HOME/weekly-ok"';
  await page.keyboard.type(`echo ready > ${destination}`);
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
  progress.interactiveProofFound = true;

  phase = 'window-close';
  const closed = page.waitForEvent('close', {timeout: 30_000});
  await page.keyboard.type('exit');
  await page.keyboard.press('Enter');
  await closed;
  progress.windowClosed = true;
} catch {
  failedPhase = phase;
} finally {
  try {
    await closeApp?.();
  } catch {
    failedPhase ??= 'app-close';
  }
  try {
    await profile?.cleanup();
  } catch {
    failedPhase ??= 'profile-cleanup';
  }
}

if (failedPhase) {
  console.error('[weekly-smoke] PTY smoke failed', {
    phase: failedPhase,
    platform: process.platform,
    ...progress
  });
  throw new Error(`Weekly PTY smoke failed during ${failedPhase}.`);
}
