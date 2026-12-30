/** @file Capture the active terminal at device scale and decode its PNG in the browser. */
import type {Page} from 'playwright';
import {scaledScreen} from './pixels';

type Screen = Readonly<{
  bounds: () => Promise<Parameters<typeof scaledScreen>[0] | null>;
  scale: () => Promise<number>;
  screenshot: (options: {clip: ReturnType<typeof scaledScreen>; scale: 'device'}) => Promise<Buffer>;
}>;

/** Example: reject a hidden terminal instead of capturing the entire window. */
export async function captureScreen(screen: Screen) {
  const box = await screen.bounds();
  if (!box) throw new Error('Terminal screen has no bounds');
  return screen.screenshot({clip: scaledScreen(box, await screen.scale()), scale: 'device'});
}

async function decode(page: Page, png: Buffer) {
  return page.evaluate(async (encoded) => {
    const binary = atob(encoded);
    const bytes = Uint8Array.from(binary, (character) => character.codePointAt(0) ?? 0);
    const bitmap = await createImageBitmap(new Blob([bytes], {type: 'image/png'}));
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Cannot decode screenshot pixels');
    context.drawImage(bitmap, 0, 0);
    bitmap.close();
    const {data, width, height} = context.getImageData(0, 0, canvas.width, canvas.height);
    return {width, height, rgba: [...data]};
  }, png.toString('base64'));
}

/** Example: bind both image operations to the same mounted page. */
export function pixelCapture(page: Page) {
  return {
    captureScreen: () =>
      captureScreen({
        bounds: () => page.locator('.term_active .xterm-screen').first().boundingBox(),
        scale: () => page.evaluate(() => devicePixelRatio),
        screenshot: (options) => page.screenshot(options)
      }),
    decode: (png: Buffer) => decode(page, png)
  };
}
export type PixelCapture = ReturnType<typeof pixelCapture>;
