/** @file Test host presentation with deterministic synthetic stripes in real Chromium. */
import {expect, test} from 'playwright/test';
import {measureCrop} from '../replay/hidpi/qualification/presentation';
import {withControlImages, auditZoom} from '../replay/hidpi/qualification/control-audit';

test('host comparison rejects shifted, empty, undersized and out-of-frame evidence', async ({page}) => {
  const size = {width: 16, height: 16};
  const area = {...size, appX: 0, appY: 0, hostX: 0, hostY: 0};
  await page.setViewportSize(size);
  const frame = async (background: string) => {
    await page.setContent(`<style>html {background:${background}}</style>`);
    return {...size, bytes: await page.screenshot()};
  };
  const app = await frame('repeating-linear-gradient(90deg, black 0px 1px, white 1px 2px)');
  const plain = await frame('black');
  const pair = {app, host: app};
  expect(await measureCrop(pair, area)).toEqual({pixels: 256, edges: 240, changed: 0});
  await expect(measureCrop(pair, {...area, hostX: 1, width: 15})).rejects.toThrow('differs');
  await expect(measureCrop({app: plain, host: plain}, area)).rejects.toThrow('glyph coverage');
  await expect(measureCrop(pair, {...area, height: 7})).rejects.toThrow('glyph coverage');
  await expect(measureCrop(pair, {...area, hostY: 1})).rejects.toThrow('outside frame');
});

test('the archive decoder measures real PNG pixels and rejects corrupt images', async ({page}) => {
  await page.setViewportSize({width: 16, height: 16});
  const image = async (colour: string) => {
    await page.setContent(`<style>html {background:${colour}}</style>`);
    return page.screenshot();
  };
  const original = await image('black');
  const controls = new Map([
    ['scale-2.png', original],
    ['scale-4.png', original],
    ['scale-stale.png', await image('white')],
    ['corrupt.png', Buffer.from('invalid')]
  ]);
  await withControlImages(
    '.',
    async (read) => {
      await auditZoom(read, {changed: 0, stale: 256}, 0);
      await expect(read('corrupt.png')).rejects.toThrow();
    },
    controls
  );
});
