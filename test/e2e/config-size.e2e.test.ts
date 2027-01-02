/** @file E2E checks for oversized config startup, reload, and CLI reads. */
import {spawnSync} from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';

import {expect, test} from 'bun:test';
import {_electron} from 'playwright';
import type {ElectronApplication, Page} from 'playwright';

import {USER_FILE_MAX_BYTES} from '@shared/config/bounded-file-policy';
import {createIsolatedE2EEnvironment, waitForRendererReady, withTimeout} from './electron-e2e-helpers';
import {replaceFileAtomically} from './keybindings-e2e-harness';

const shouldRunE2E = process.env.RUN_E2E === '1';
const e2eTest = shouldRunE2E ? test : test.skip;
const launchTimeoutMs = process.env.CI === 'true' ? 30_000 : 20_000;
const closeTimeoutMs = 5000;
const rendererReadyTimeoutMs = process.env.CI === 'true' ? 30_000 : 20_000;
const outputTimeoutMs = 10_000;
const pollIntervalMs = 50;

type LaunchedApp = Readonly<{
  app: ElectronApplication;
  page: Page;
  waitForOutput: (matcher: RegExp, description: string) => Promise<string>;
}>;

/** Builds parseable JSON5 text whose source byte count is exactly one over the ceiling. */
const oversizedConfig = (fontSize: number): string => {
  const prefix = `{
  config: {fontSize: ${fontSize}}
}
`;
  const paddingBytes = USER_FILE_MAX_BYTES.config + 1 - Buffer.byteLength(prefix);
  if (paddingBytes < 0) throw new Error('Config fixture exceeds its byte ceiling before padding.');
  return `${prefix}${' '.repeat(paddingBytes)}`;
};

/** Selects Linux sandbox flags only for environments that require them. */
const developmentLaunchArgs = (): string[] => {
  const entry = path.resolve('dist/app/e2e-entry.mjs');
  if (process.platform !== 'linux') return [entry];
  if (process.env.CI !== 'true' && process.env.ELECTRON_DISABLE_SANDBOX !== '1') return [entry];
  return ['--no-sandbox', '--disable-setuid-sandbox', entry];
};

/** Waits for one main-process line and reports early exit or timeout. */
const waitForMainProcessOutput = async (
  child: ReturnType<ElectronApplication['process']>,
  output: () => string,
  matcher: RegExp,
  description: string
): Promise<string> => {
  const deadline = Date.now() + outputTimeoutMs;
  while (Date.now() < deadline) {
    const currentOutput = output();
    const match = matcher.exec(currentOutput);
    if (match !== null) return match[0];
    if (child.exitCode !== null) {
      throw new Error(`Electron exited before ${description}. Output:\n${currentOutput}`);
    }
    await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
  }
  throw new Error(`Timed out waiting for ${description}. Output:\n${output()}`);
};

/** Launches the development E2E app and captures main-process output for reload barriers. */
const launchDevelopmentApp = async (
  environment: Awaited<ReturnType<typeof createIsolatedE2EEnvironment>>
): Promise<LaunchedApp> => {
  const app = await _electron.launch({
    args: developmentLaunchArgs(),
    env: {...environment.env, RUN_E2E: '1'},
    timeout: launchTimeoutMs
  });
  const child = app.process();
  let output = '';
  const append = (chunk: Buffer) => {
    output += chunk.toString();
  };
  child.stdout?.on('data', append);
  child.stderr?.on('data', append);

  const page = await withTimeout(app.firstWindow(), launchTimeoutMs);
  await waitForRendererReady(page, rendererReadyTimeoutMs);
  const waitForOutput = (matcher: RegExp, description: string): Promise<string> =>
    waitForMainProcessOutput(child, () => output, matcher, description);
  return {app, page, waitForOutput};
};

/** Opens Settings and waits until the config's expected font size is hydrated. */
const openFontSizeControl = async (page: Page, expectedInitialValue: string) => {
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+,' : 'Control+,');
  const control = page.locator('#core-fontSize-control');
  await control.waitFor({state: 'visible', timeout: rendererReadyTimeoutMs});
  // The Settings control mounts before the renderer's init IPC hydrates it.
  await page.waitForFunction(
    (expectedValue) => {
      const fontSizeControl = document.querySelector<HTMLInputElement>('#core-fontSize-control');
      return fontSizeControl?.value === expectedValue;
    },
    expectedInitialValue,
    {timeout: rendererReadyTimeoutMs}
  );
  return control;
};

/** Closes Electron before the isolated home directory is removed. */
const closeApp = async (app: ElectronApplication): Promise<void> => {
  const child = app.process();
  try {
    await withTimeout(app.close(), closeTimeoutMs);
  } catch (error) {
    if (child.exitCode === null && child.signalCode === null) {
      const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()));
      child.kill('SIGKILL');
      await withTimeout(exited, closeTimeoutMs);
    }
    throw error;
  }
};

e2eTest(
  'E2E-CFG-1 oversized startup config falls back without changing source bytes',
  async () => {
    const environment = await createIsolatedE2EEnvironment();
    const source = oversizedConfig(23);
    const configPath = await environment.seedFile({
      configDir: environment.velocettyConfigDir,
      contents: source,
      fileName: 'config.json5'
    });
    const before = await fs.readFile(configPath);
    let app: ElectronApplication | undefined;
    try {
      const launched = await launchDevelopmentApp(environment);
      app = launched.app;
      const fontSize = await openFontSizeControl(launched.page, '12');
      const actualFontSize = await fontSize.inputValue();
      const fileAfterStartup = await fs.readFile(configPath);
      expect(actualFontSize).toBe('12');
      expect(fileAfterStartup.equals(before)).toBe(true);
    } finally {
      try {
        if (app !== undefined) await closeApp(app);
      } finally {
        await environment.cleanup();
      }
    }
  },
  45_000
);

e2eTest(
  'E2E-CFG-2 oversized reload preserves the accepted setting and source bytes',
  async () => {
    const environment = await createIsolatedE2EEnvironment();
    const configPath = await environment.seedFile({
      configDir: environment.velocettyConfigDir,
      contents: '{config: {fontSize: 16}}\n',
      fileName: 'config.json5'
    });
    let app: ElectronApplication | undefined;
    try {
      const launched = await launchDevelopmentApp(environment);
      app = launched.app;
      const fontSize = await openFontSizeControl(launched.page, '16');
      const acceptedFontSize = await fontSize.inputValue();
      expect(acceptedFontSize).toBe('16');

      const oversized = oversizedConfig(23);
      await replaceFileAtomically({contents: oversized, filePath: configPath});
      await launched.waitForOutput(
        /\[config\] import decision phase=reload config=fallback cause=too-large\b/,
        'the bounded reload refusal'
      );
      // The importer logs its decision before the Settings snapshot reaches the renderer.
      await launched.page
        .locator('#core-fontSize-control:disabled')
        .waitFor({state: 'visible', timeout: outputTimeoutMs});
      const actualFontSize = await fontSize.inputValue();
      const fileAfterReload = await fs.readFile(configPath);
      expect(actualFontSize).toBe('16');
      expect(fileAfterReload.equals(Buffer.from(oversized))).toBe(true);
    } finally {
      try {
        if (app !== undefined) await closeApp(app);
      } finally {
        await environment.cleanup();
      }
    }
  },
  45_000
);

e2eTest(
  'E2E-CLI-1 plugin listing refuses an oversized real config without changing it',
  async () => {
    const environment = await createIsolatedE2EEnvironment();
    const configPath = await environment.seedFile({
      configDir: environment.velocettyConfigDir,
      contents: oversizedConfig(23),
      fileName: 'config.json5'
    });
    const before = await fs.readFile(configPath);
    try {
      const result = spawnSync(process.execPath, [path.resolve('cli/index.ts'), 'list'], {
        cwd: process.cwd(),
        env: environment.env,
        encoding: 'utf8',
        timeout: 15_000
      });
      if (result.error !== undefined) throw result.error;
      const fileAfterList = await fs.readFile(configPath);
      expect(result.status).not.toBe(0);
      expect(`${result.stdout}\n${result.stderr}`).toContain('source byte limit');
      expect(fileAfterList.equals(before)).toBe(true);
    } finally {
      await environment.cleanup();
    }
  },
  20_000
);
