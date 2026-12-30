/** @file Packaged pointer and keyboard smoke test for stable root-tab moves. */
import path from 'node:path';
import {test} from 'bun:test';
import {_electron} from 'playwright';

import {createIsolatedE2EEnvironment, resolveLaunchConfig, waitForRendererReady} from './electron-e2e-helpers';
import {observer, railConfig} from './vertical-tab-reorder-probes';
import {exerciseReorder} from './vertical-tab-reorder-scenarios';

const smokeTest = process.env.RUN_E2E === '1' ? test : test.skip;
const timeoutMs = process.env.CI === 'true' ? 90_000 : 60_000;

smokeTest(
  'packaged vertical rail reorders roots without changing panes or Settings',
  async () => {
    const environment = await createIsolatedE2EEnvironment();
    await Bun.write(
      path.join(environment.velocettyConfigDir, 'plugins', 'local', 'reorder-observer', 'index.js'),
      observer
    );
    const configPath = await environment.seedFile({
      configDir: environment.velocettyConfigDir,
      fileName: 'config.json5',
      contents: railConfig(true)
    });
    const {pathToBinary, launchArgs} = resolveLaunchConfig();
    const app = await _electron.launch({
      executablePath: pathToBinary,
      args: [...launchArgs, '--force-device-scale-factor=1.5'],
      env: environment.env,
      timeout: 30_000
    });
    try {
      const page = await app.firstWindow({timeout: 15_000});
      await waitForRendererReady(page, 20_000);
      await exerciseReorder(app, page, configPath);
    } finally {
      try {
        await app.close();
      } finally {
        await environment.cleanup();
      }
    }
  },
  timeoutMs
);
