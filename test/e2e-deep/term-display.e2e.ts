/** @file Check the packaged xterm scrollbar against live pane border changes. */
import {_electron, type Page} from 'playwright';
import {expect, test} from 'playwright/test';
import path from 'node:path';
import type {Terminal} from '@xterm/xterm';
import {installTerminalObserver} from '../testUtils/terminal-observer';
import {createIsolatedE2EEnvironment, resolveLaunchConfig, waitForRendererReady} from '../e2e/electron-e2e-helpers';

type CursorFrame = {x: number; y: number; width: number; height: number; col: number; row: number};
declare global {
  var __e2eCursorFrames: CursorFrame[] | undefined;
}

const config = (borderColor: string, localPlugins: string[] = []) =>
  JSON.stringify({
    config: {
      shell: '/bin/bash',
      shellArgs: [
        '--noprofile',
        '--norc',
        '-c',
        String.raw`for n in {1..500}; do printf 'LINE-%04d\r\n' "$n"; done; exec sleep 90`
      ],
      webGLRenderer: false,
      borderColor
    },
    plugins: [],
    localPlugins
  });

type Profile = Awaited<ReturnType<typeof createIsolatedE2EEnvironment>>;

async function seedCursorPlugin(profile: Profile) {
  await profile.seedFile({
    fileName: 'config.json5',
    configDir: profile.velocettyConfigDir,
    contents: config('#123456', ['e2e-cursor'])
  });
  const pluginDir = path.join(profile.velocettyConfigDir, 'plugins/local/e2e-cursor');
  await profile.seedFile({
    fileName: 'package.json',
    configDir: pluginDir,
    contents: JSON.stringify({name: 'e2e-cursor', version: '1.0.0', main: 'index.js'})
  });
  await profile.seedFile({
    fileName: 'index.js',
    configDir: pluginDir,
    contents:
      'exports.getTermProps = (_uid, _parent, props) => ({...props, onCursorMove(frame) { (globalThis.__e2eCursorFrames ??= []).push(frame); }});'
  });
}

async function sampleCursor(page: Page, scale: number, index: number) {
  return page.evaluate(
    async ({scale, index}) => {
      document.body.style.zoom = `${scale * 100}%`;
      // SAFETY: the observer stores the mounted xterm Terminal instance.
      const term = globalThis.__velocettyRestoreCapture?.terminal as Terminal | undefined;
      if (!term?.element) throw new Error('No mounted xterm grid');
      const grid = term.element.querySelector('.xterm-screen');
      if (!grid) throw new Error('No rendered xterm screen');
      globalThis.__e2eCursorFrames = [];
      let xtermMoves = 0;
      const subscription = term.onCursorMove(() => {
        xtermMoves += 1;
      });
      await new Promise<void>((resolve) => term.write(`\u001B[${index + 2};${index + 4}H`, resolve));
      subscription.dispose();
      return {
        frame: globalThis.__e2eCursorFrames.at(-1),
        count: globalThis.__e2eCursorFrames.length,
        xtermMoves,
        rect: grid.getBoundingClientRect().toJSON(),
        cols: term.cols,
        rows: term.rows
      };
    },
    {scale, index}
  );
}

function verifyCursorSample(result: Awaited<ReturnType<typeof sampleCursor>>, zoom: number, index: number) {
  expect(result.count).toBeGreaterThan(0);
  expect(result.xtermMoves).toBeGreaterThan(0);
  const frame = result.frame;
  if (!frame) throw new Error(`No cursor callback at ${zoom * 100}% zoom`);
  expect(frame.col).toBe(index + 3);
  expect(frame.row).toBe(index + 1);
  expect(frame.width).toBeCloseTo(result.rect.width / result.cols, 2);
  expect(frame.height).toBeCloseTo(result.rect.height / result.rows, 2);
  expect(frame.x).toBeCloseTo(frame.col * frame.width, 2);
  expect(frame.y).toBeCloseTo(frame.row * frame.height, 2);
  return frame.width;
}

test('a live border colour changes the rendered scrollbar in each interaction state', async () => {
  test.skip(process.platform !== 'linux' || !process.env.DISPLAY, 'Requires Linux X11');
  const profile = await createIsolatedE2EEnvironment();
  try {
    await profile.seedFile({
      fileName: 'config.json5',
      configDir: profile.velocettyConfigDir,
      contents: config('#123456')
    });
    const {pathToBinary, launchArgs} = resolveLaunchConfig();
    const app = await _electron.launch({executablePath: pathToBinary, args: [...launchArgs], env: profile.env});
    try {
      const page = await app.firstWindow();
      await waitForRendererReady(page, 15_000);
      const slider = page.locator('.xterm .scrollbar.vertical .slider').first();
      await expect(slider).toBeVisible();
      const style = () => slider.evaluate((element) => globalThis.getComputedStyle(element).backgroundColor);
      expect(await style()).toBe('rgb(18, 52, 86)');
      await profile.seedFile({
        fileName: 'config.json5',
        configDir: profile.velocettyConfigDir,
        contents: config('#a05c12')
      });
      await expect.poll(style).toBe('rgb(160, 92, 18)');
      await slider.hover();
      expect(await style()).toBe('rgb(160, 92, 18)');
      await page.mouse.down();
      try {
        expect(await style()).toBe('rgb(160, 92, 18)');
      } finally {
        await page.mouse.up();
      }
    } finally {
      await app.close();
    }
  } finally {
    await profile.cleanup();
  }
});

test('a plug-in cursor callback follows the rendered grid at four zoom levels', async () => {
  test.skip(process.platform !== 'linux' || !process.env.DISPLAY, 'Requires Linux X11');
  const profile = await createIsolatedE2EEnvironment();
  try {
    await seedCursorPlugin(profile);
    const {pathToBinary, launchArgs} = resolveLaunchConfig();
    const app = await _electron.launch({executablePath: pathToBinary, args: [...launchArgs], env: profile.env});
    try {
      const page = await app.firstWindow();
      await waitForRendererReady(page, 15_000);
      await installTerminalObserver(page);
      const cellWidths: number[] = [];
      for (const [index, zoom] of [0.75, 1, 1.25, 2].entries()) {
        cellWidths.push(verifyCursorSample(await sampleCursor(page, zoom, index), zoom, index));
      }
      expect(cellWidths).toEqual(cellWidths.toSorted((left, right) => left - right));
      expect(cellWidths[3]).toBeGreaterThan(cellWidths[0]);
    } finally {
      await app.close();
    }
  } finally {
    await profile.cleanup();
  }
});
