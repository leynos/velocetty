/** @file Pins the renderer HTML policy, its placement and executable script sources. */
import {readFileSync} from 'node:fs';
import {afterAll, expect, test} from 'bun:test';
import {Window} from 'happy-dom';

const rendererHtml = readFileSync(new URL('../../app/index.html', import.meta.url), 'utf8');
const window = new Window();
const document = new window.DOMParser().parseFromString(rendererHtml, 'text/html');
afterAll(async () => await window.happyDOM.close());

test('one CSP precedes all styles, linked resources and scripts', () => {
  const selector = 'meta[http-equiv="Content-Security-Policy" i]';
  const policies = document.querySelectorAll(selector);
  expect(policies).toHaveLength(1);
  expect(document.querySelector(`${selector}, style, link, script`)).toBe(policies[0]);
  const directives = (policies[0]?.getAttribute('content') ?? '').split(';').map((item) => {
    const [name, ...sources] = item.trim().split(/\s+/);
    return [name, sources];
  });
  expect(directives).toHaveLength(4);
  expect(Object.fromEntries(directives)).toEqual({
    'script-src': ["'self'", "'wasm-unsafe-eval'"],
    'object-src': ["'none'"],
    'base-uri': ["'none'"],
    'form-action': ["'none'"]
  });
});

test('renderer HTML loads one external script with no inline code or event handlers', () => {
  const scripts = document.querySelectorAll('script');
  expect(scripts).toHaveLength(1);
  expect(scripts[0]?.getAttribute('src')).toBe('renderer/bundle.js');
  expect(scripts[0]?.textContent?.trim()).toBe('');
  const attributes = [...document.querySelectorAll('*')].flatMap((element) => element.getAttributeNames());
  expect(attributes.filter((name) => /^on/i.test(name))).toEqual([]);
});
