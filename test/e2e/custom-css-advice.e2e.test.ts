/** @file Exercise the configuration notification port without showing desktop notifications. */
import {copyFile} from 'node:fs/promises';
import {expect, test} from 'bun:test';
import path from 'node:path';
import {_electron} from 'playwright';
import {SUPPORTED_STYLE_HOOKS} from '../../app/config/custom-css/retired-style-hooks';
import {createIsolatedE2EEnvironment, waitForRendererReady} from './electron-e2e-helpers';

declare global {
  var cssWarnings: string[];
}
const launchTest = process.env.RUN_E2E === '1' ? test : test.skip;
for (const css of ['.tab_tab {color:red}', '.term_term {color:red}']) {
  launchTest(
    'report only retired selectors in ' + css,
    async () => {
      const profile = await createIsolatedE2EEnvironment();
      try {
        const save = (fontSize: number) =>
          profile.seedFile({
            configDir: profile.velocettyConfigDir,
            fileName: 'config.json5',
            contents: JSON.stringify({config: {css, fontSize}, plugins: [], localPlugins: []})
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
