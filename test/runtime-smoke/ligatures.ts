/**
 * @file Compare the packaged Linux terminal with an independent Fira Code control.
 * See docs/xterm-runtime-smoke.md for the font prerequisite and interpretation.
 * The probe reports changes without baking today's renderer limitations into CI.
 */
import assert from 'node:assert/strict';
import path from 'node:path';
import {_electron, type Locator, type Page} from 'playwright';

import {createIsolatedE2EEnvironment, waitForRendererReady} from '../e2e/electron-e2e-helpers';
import {installTerminalObserver} from '../testUtils/terminal-observer';
import {liveContexts} from '../replay/contexts';
import {waitForFit} from '../replay/pty-fit';
import {decodeRapidPng} from './rapid-png';

const operators = '=> != === -> >= ==';
const plain = 'abcdef gggg';
type Backend = 'dom' | 'webgl';

function changedPixels(before: Buffer, after: Buffer) {
  const a = decodeRapidPng(before);
  const b = decodeRapidPng(after);
  assert.deepEqual([a.width, a.height, a.channels], [b.width, b.height, b.channels]);
  let count = 0;
  for (let i = 0; i < a.pixels.length; i += a.channels) {
    if (!a.pixels.subarray(i, i + a.channels).equals(b.pixels.subarray(i, i + a.channels))) count++;
  }
  return count;
}

async function assertFiraCode(page: Page, selector: string) {
  const client = await page.context().newCDPSession(page);
  try {
    await client.send('DOM.enable');
    await client.send('CSS.enable');
    const {root} = await client.send('DOM.getDocument');
    const {nodeId} = await client.send('DOM.querySelector', {nodeId: root.nodeId, selector});
    const {fonts} = await client.send('CSS.getPlatformFontsForNode', {nodeId});
    assert.deepEqual(
      fonts.map((font) => font.postScriptName),
      ['FiraCode-Regular']
    );
  } finally {
    await client.detach();
  }
}

async function captureFeature(surface: Locator, targets: Locator, enabled: boolean) {
  await targets.evaluateAll(
    (elements, setting) => {
      for (const element of elements) {
        if (element instanceof HTMLElement) element.style.setProperty('font-feature-settings', setting, 'important');
      }
    },
    enabled ? '"calt" 1' : '"calt" 0'
  );
  return surface.screenshot();
}

async function independentControl(page: Page) {
  await page.evaluate((text) => {
    const sample = document.createElement('div');
    sample.id = 'font-control';
    sample.style.cssText =
      'position:fixed;top:0;left:0;z-index:99999;font:18px/24px "Fira Code";white-space:pre;background:black;color:white';
    sample.textContent = text;
    document.body.append(sample);
  }, operators);
  const sample = page.locator('#font-control');
  const off = await captureFeature(sample, sample, false);
  const on = await captureFeature(sample, sample, true);
  await assertFiraCode(page, '#font-control');
  const delta = changedPixels(off, on);
  assert.ok(delta > 0, 'The independent Fira Code sample did not shape');
  return delta;
}

async function compareDom(page: Page, screen: Locator, baseline: Buffer) {
  const selector = '.xterm-rows > div:first-child span';
  await assertFiraCode(page, selector);
  const spans = page.locator(selector);
  const off = await captureFeature(screen, spans, false);
  const on = await captureFeature(screen, spans, true);
  assert.ok(changedPixels(off, on) > 0, 'The DOM control did not respond to calt');
  return {vsForcedOff: changedPixels(baseline, off), vsForcedOn: changedPixels(baseline, on)};
}

async function waitForSample(page: Page) {
  await waitForRendererReady(page, 45_000);
  await installTerminalObserver(page);
  await page.waitForFunction(
    ({operators, plain}) => {
      const buffer = globalThis.__velocettyRestoreCapture?.terminal.buffer.active;
      return (
        buffer?.getLine(0)?.translateToString(true) === operators &&
        buffer.getLine(1)?.translateToString(true) === plain
      );
    },
    {operators, plain}
  );
  await waitForFit(page, 500);
}

// Locate the gap between the two white rows without assuming a particular line height.
function plainPixels(image: Buffer) {
  const {width, channels, pixels, height} = decodeRapidPng(image);
  const stride = width * channels;
  const ink = Array.from({length: height}, (_, y) =>
    pixels.subarray(y * stride, (y + 1) * stride).some((value, index) => index % channels === 0 && value > 128)
  );
  const first = ink.indexOf(true);
  const gap = ink.indexOf(false, first);
  const second = ink.indexOf(true, gap);
  assert.ok(first !== -1 && gap > first && second > gap, 'Expected visible operators and a plain control row');
  return pixels.subarray(second * stride);
}

async function observe(page: Page, backend: Backend, disableLigatures: boolean) {
  await waitForSample(page);
  assert.equal(await liveContexts(page), backend === 'webgl' ? 1 : 0);
  const screen = page.locator('.xterm-screen');
  const baseline = await screen.screenshot();
  assert.equal(changedPixels(baseline, await screen.screenshot()), 0, 'Unstable terminal capture');
  const dom = backend === 'dom' ? await compareDom(page, screen, baseline) : undefined;
  const control = await independentControl(page);
  console.log({backend, disableLigatures, control, ...dom});
  return baseline;
}

async function capture(backend: Backend, disableLigatures: boolean) {
  const profile = await createIsolatedE2EEnvironment();
  try {
    const config = {
      shell: '/bin/bash',
      shellArgs: ['--noprofile', '--norc', '-c', `printf '\\033[?25l%s\\n%s' '${operators}' '${plain}'; read -r`],
      fontFamily: 'Fira Code',
      fontSize: 18,
      disableLigatures,
      webGLRenderer: backend === 'webgl'
    };
    await profile.seedFile({
      configDir: profile.velocettyConfigDir,
      fileName: 'config.json5',
      contents: JSON.stringify({config, plugins: [], localPlugins: []})
    });
    const app = await _electron.launch({
      executablePath: path.resolve('dist/linux-unpacked/hyper'),
      args: ['--no-sandbox', '--force-device-scale-factor=1', '--use-angle=swiftshader'],
      env: {...profile.env, RUN_E2E: '1'}
    });
    try {
      return await observe(await app.firstWindow(), backend, disableLigatures);
    } finally {
      await app.close();
    }
  } finally {
    await profile.cleanup();
  }
}

for (const backend of ['dom', 'webgl'] as const) {
  const enabled = await capture(backend, false);
  const disabled = await capture(backend, true);
  assert.ok(plainPixels(enabled).equals(plainPixels(disabled)), 'Plain text changed');
  console.log({backend, toggle: changedPixels(enabled, disabled)});
}
