/** @file Packaged pointer and keyboard smoke test for stable root-tab moves. */
import {test} from 'bun:test';
import {_electron} from 'playwright';

import {createIsolatedE2EEnvironment, resolveLaunchConfig, waitForRendererReady} from './electron-e2e-helpers';
import {exerciseReorder} from './vertical-tab-reorder-scenarios';

const smokeTest = process.env.RUN_E2E === '1' ? test : test.skip;
const timeoutMs = process.env.CI === 'true' ? 90_000 : 60_000;

smokeTest(
  'packaged vertical rail reorders roots without changing panes or Settings',
  async () => {
    const environment = await createIsolatedE2EEnvironment();
    await environment.seedFile({
      configDir: environment.velocettyConfigDir,
      fileName: 'config.json5',
      contents: '{config: {verticalTabs: true, disableAutoUpdates: true}, plugins: [], localPlugins: []}'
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
      await exerciseReorder(page);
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
