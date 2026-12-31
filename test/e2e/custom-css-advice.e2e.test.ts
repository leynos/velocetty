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
        const colors = {...fallbackColors(), black: '#123456'};
        const profiles = [
          {name: 'default', config: {}},
          {name: 'work', config: {fontSize: 26}}
        ];
        const configDir = path.join(profile.velocettyConfigDir, 'plugins/local/theme');
        await profile.seedFile({configDir, fileName: 'package.json', contents: '{"version":"1.0.0"}'});
        await profile.seedFile({
          configDir,
          fileName: 'index.js',
          contents: `exports.decorateConfig = config => {
            if (config.fontSize !== 26) return {...config, colors: {}, css: config.css + '.tabs_nav{}'};
            if (process.env.TEST_DECORATOR === 'mutate') {
              config.css += '.header_headerRounded{}';
              throw new Error('mutated');
            }
            if (process.env.TEST_DECORATOR === 'throw') throw new Error('failed');
            if (process.env.TEST_DECORATOR === 'invalid') return null;
            return {...config, css: config.css + '.header_header{}'};
          };`
        });
        const save = (fontSize: number) =>
          profile.seedFile({
            configDir: profile.velocettyConfigDir,
            fileName: 'config.json5',
            contents: JSON.stringify({config: {css, colors, fontSize, profiles}, plugins: [], localPlugins: ['theme']})
          });
        await save(14);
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
          // Changing the font proves that the watcher delivered the same CSS a second time.
          const measured = (size: number) =>
            page.waitForFunction(
              (value) => document.querySelector<HTMLElement>('.xterm-char-measure-element')?.style.fontSize === value,
              size + 'px',
              {timeout: 8000}
            );
          await measured(14);
          const before = await app.evaluate(() => globalThis.cssWarnings);
          expect(before).toHaveLength(css.startsWith('.tab_tab') ? 1 : 0);
          await save(18);
          await measured(18);
          const warnings = await app.evaluate(() => globalThis.cssWarnings);
          expect(warnings).toEqual(before);
          if (warnings.length > 0) expect(warnings[0]).toContain('.tab_tab');
          const result = await app.evaluate(({app}) => {
            const config = app.plugins.getDecoratedConfig('default');
            return {colors: config.colors, css: config.css, notices: globalThis.pluginWarnings};
          });
          expect(result.colors).toMatchObject(colors);
          expect(result.css).toBe(css + '.tabs_nav{}');
          expect(result.notices).toEqual([
            expect.stringContaining('Retired CSS selectors: .header_header, .tabs_nav.')
          ]);
          const deliver = (name: string, mode = '') =>
            app.evaluate(
              ({app}, {name, mode}) => {
                process.env.TEST_DECORATOR = mode;
                const config = app.plugins.deliverRendererConfig(name);
                return [config.css, app.plugins.getDeprecatedConfig().theme?.retiredHooks];
              },
              {name, mode}
            );
          const both = ['header_header', 'tabs_nav'];
          expect(await deliver('default')).toEqual([css + '.tabs_nav{}', both]);
          for (const mode of ['throw', 'invalid']) {
            expect(await deliver('work')).toEqual([css + '.header_header{}', both]);
            expect(await deliver('work', mode)).toEqual([css, ['tabs_nav']]);
          }
          expect(await deliver('work', 'mutate')).toEqual([
            css + '.header_headerRounded{}',
            ['header_headerRounded', 'tabs_nav']
          ]);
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
