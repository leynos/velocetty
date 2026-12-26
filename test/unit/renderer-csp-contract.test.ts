/** @file Pins the renderer HTML script policy and executable script sources. */
import {readFileSync} from 'node:fs';
import {expect, test} from 'bun:test';
import {Window} from 'happy-dom';

const rendererHtml = readFileSync(new URL('../../app/index.html', import.meta.url), 'utf8');
const document = new Window().document;
document.write(rendererHtml);

test('renderer CSP permits bundled scripts and refuses inline execution', () => {
  const policy = document.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute('content');
  expect(policy).toBe("script-src 'self' 'wasm-unsafe-eval'; object-src 'none'; base-uri 'none'; form-action 'none'");
  expect(policy).not.toContain("'unsafe-inline'");
  expect(policy).not.toContain("'unsafe-eval'");
});

test('renderer HTML loads one external script and has no inline scripts', () => {
  const scripts = [...document.querySelectorAll('script')];
  expect(scripts).toHaveLength(1);
  expect(scripts[0]?.getAttribute('src')).toBe('renderer/bundle.js');
  expect(scripts[0]?.textContent?.trim()).toBe('');
});
