/** @file Exercise the configuration notification port without showing desktop notifications. */
import {copyFile} from 'node:fs/promises';
import {expect, test} from 'bun:test';
import path from 'node:path';
import {_electron} from 'playwright';
import {fallbackColors} from '../../app/utils/colours';
import {SUPPORTED_STYLE_HOOKS} from '../../app/config/custom-css/retired-style-hooks';
import {createIsolatedE2EEnvironment, waitForRendererReady} from './electron-e2e-helpers';

declare global {
  var cssWarnings: string[];
  var pluginWarnings: string[];
}
const launchTest = process.env.RUN_E2E === '1' ? test : test.skip;
for (const css of ['.tab_tab {color:red}', '.term_term {color:red}']) {
  launchTest(
    'report only retired selectors in ' + css,
    async () => {
      const profile = await createIsolatedE2EEnvironment();
      try {
        const expectedColors = {...fallbackColors(), black: '#123456'};
        const configDir = path.join(profile.velocettyConfigDir, 'plugins/local/theme');
        await profile.seedFile({configDir, fileName: 'package.json', contents: '{"version":"1.0.0"}'});
        await profile.seedFile({
          configDir,
          fileName: 'index.js',
          contents: "exports.decorateConfig = config => ({...config, colors: {}, css: config.css + '.tabs_nav{}'});"
        });
        await profile.seedFile({
          configDir: profile.velocettyConfigDir,
          fileName: 'config.json5',
          contents: JSON.stringify({config: {css, colors: expectedColors}, plugins: [], localPlugins: ['theme']})
        });
        await copyFile('test/e2e/css-warning-entry.mjs', 'dist/app/css-warning-entry.mjs');
        const binary = await Bun.file('node_modules/electron/path.txt').text();
        const app = await _electron.launch({
          executablePath: path.resolve('node_modules/electron/dist', binary.trim()),
          args: ['--no-sandbox', path.resolve('dist/app/css-warning-entry.mjs')],
          env: {...profile.env, RUN_E2E: '1'}
        });
        try {
          const page = await app.firstWindow({timeout: 60_000});
          await waitForRendererReady(page, 45_000);
          for (const {selector} of SUPPORTED_STYLE_HOOKS) {
            if (selector !== '.fullScreen')
              await page.locator(selector).first().waitFor({state: 'attached', timeout: 5000});
          }
          const warnings = await app.evaluate(() => globalThis.cssWarnings);
          expect(warnings).toHaveLength(css.startsWith('.tab_tab') ? 1 : 0);
          if (warnings.length > 0) expect(warnings[0]).toContain('.tab_tab');
          const result = await app.evaluate(({app}) => {
            const {css, colors} = app.plugins.getDecoratedConfig('default');
            return {
              css,
              colors,
              hooks: app.plugins.getDeprecatedConfig().theme?.retiredHooks,
              notices: globalThis.pluginWarnings
            };
          });
          expect(result).toEqual({
            css: css + '.tabs_nav{}',
            colors: expect.objectContaining(expectedColors),
            hooks: ['tabs_nav'],
            notices: [expect.stringContaining('Retired CSS selectors: .tabs_nav.')]
          });
        } finally {
          await app.close();
        }
      } finally {
        await profile.cleanup();
      }
    },
    100_000
  );
}
