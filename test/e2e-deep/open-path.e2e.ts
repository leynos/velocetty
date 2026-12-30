/** @file Exercise desktop opens through the packaged renderer, main process and real Linux PTYs. */
import {mkdir, readFile, readdir, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {_electron} from 'playwright';
import {expect, test} from 'playwright/test';
import type {ElectronApplication} from 'playwright';

import {createIsolatedE2EEnvironment, resolveLaunchConfig, waitForRendererReady} from '../e2e/electron-e2e-helpers';

// Each shell records its initial cwd and every input character without executing
// the line. A final test keystroke fences off late or accidental submissions.
const recorder = `
stty raw -echo
file="$HOME/probe-$$"
: > "$file.input"
printf %s "$PWD" > "$file.cwd"
printf 'ready'
while IFS= read -r -N 1 char; do printf %s "$char" >> "$file.input"; done
`;

async function sessions(home: string) {
  const entries = await readdir(home);
  return entries.filter((name) => name.startsWith('probe-') && name.endsWith('.cwd'));
}

async function openPath(app: ElectronApplication, home: string, target: string) {
  const before = await sessions(home);
  await app.evaluate(({app}, value) => {
    // SAFETY: the synthetic OS event only needs its acknowledgement method.
    app.emit('open-file', {preventDefault() {}} as Electron.Event, value);
  }, target);
  const added = async () => {
    const current = await sessions(home);
    return current.filter((name) => !before.includes(name));
  };
  await expect.poll(added).toHaveLength(1);
  const [file] = await added();
  return path.join(home, file.slice(0, -4));
}

test('directory opens set the child cwd and file opens insert only in the requested shell', async () => {
  test.skip(process.platform !== 'linux', 'Uses Bash and the Linux foreground-shell lookup');
  const profile = await createIsolatedE2EEnvironment();
  const home = profile.tempHome;
  const dir = path.join(home, "O'Brien folder");
  const file = path.join(home, 'regular file');
  try {
    await mkdir(dir);
    await writeFile(file, '');
    await profile.seedFile({
      configDir: profile.velocettyConfigDir,
      fileName: 'config.json5',
      contents: JSON.stringify({
        config: {shell: '/bin/bash', shellArgs: ['--noprofile', '--norc', '-c', recorder]},
        plugins: [],
        localPlugins: []
      })
    });
    const {pathToBinary, launchArgs} = resolveLaunchConfig();
    const app = await _electron.launch({
      executablePath: pathToBinary,
      args: [...launchArgs, `--user-data-dir=${path.join(home, 'state')}`],
      env: profile.env
    });
    try {
      const page = await app.firstWindow();
      await waitForRendererReady(page, 15_000);
      await expect.poll(() => sessions(home)).toHaveLength(1);
      const [first] = await sessions(home);
      const directorySession = await openPath(app, home, dir);
      await expect.poll(() => readFile(directorySession + '.cwd', 'utf8')).toBe(dir);
      const fileSession = await openPath(app, home, file);
      const observed = () => readFile(fileSession + '.input', 'utf8');
      await expect.poll(observed).toBe(`'${file}'`);
      await page.keyboard.type('x');
      await expect.poll(observed).toBe(`'${file}'x`);
      expect(await readFile(directorySession + '.input', 'utf8')).toBe('');
      const firstInput = path.join(home, first.replace('.cwd', '.input'));
      expect(await readFile(firstInput, 'utf8')).toBe('');
    } finally {
      await app.close();
    }
  } finally {
    await profile.cleanup();
  }
});

test('opening an executable runs it in the new terminal session', async () => {
  test.skip(process.platform !== 'linux', 'Uses a POSIX executable and Bash foreground lookup');
  const profile = await createIsolatedE2EEnvironment();
  const home = profile.tempHome;
  const executable = path.join(home, "run 'me'.sh");
  const result = path.join(home, 'launched-pid');
  try {
    await writeFile(executable, '#!/bin/sh\nprintf "%s" "$PPID" > "$HOME/launched-pid"\n', {mode: 0o700});
    await profile.seedFile({
      configDir: profile.velocettyConfigDir,
      fileName: 'config.json5',
      contents: JSON.stringify({
        config: {shell: '/bin/bash', shellArgs: ['--noprofile', '--norc', '-i']},
        plugins: [],
        localPlugins: []
      })
    });
    const {pathToBinary, launchArgs} = resolveLaunchConfig();
    const app = await _electron.launch({
      executablePath: pathToBinary,
      args: [...launchArgs, `--user-data-dir=${path.join(home, 'state')}`],
      env: profile.env
    });
    try {
      const page = await app.firstWindow();
      await waitForRendererReady(page, 15_000);
      const before = await app.evaluate(({BrowserWindow}) => [...BrowserWindow.getAllWindows()[0].sessions.keys()]);
      await app.evaluate(({app}, target) => {
        // SAFETY: the synthetic OS event only needs its acknowledgement method.
        app.emit('open-file', {preventDefault() {}} as Electron.Event, target);
      }, executable);
      await expect
        .poll(() =>
          readFile(result, 'utf8')
            .then((text) => /^[1-9]\d*$/.test(text))
            .catch(() => false)
        )
        .toBe(true);
      const launchedPid = Number(await readFile(result, 'utf8'));
      const newSessionPid = () =>
        app.evaluate(({BrowserWindow}, previous) => {
          const sessions = BrowserWindow.getAllWindows()[0].sessions;
          return [...sessions].find(([uid]) => !previous.includes(uid))?.[1].pty?.pid ?? null;
        }, before);
      await expect.poll(newSessionPid).toBe(launchedPid);
    } finally {
      await app.close();
    }
  } finally {
    await profile.cleanup();
  }
});
