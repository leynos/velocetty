/** @file Capture terminal crops from Electron's compositor and retain the measured PNG images. */
import {createHash} from 'node:crypto';
import {writeFile} from 'node:fs/promises';
import path from 'node:path';
import type {Probe} from '../launch';
import type {Rectangle} from 'electron';

type Image = {base64: string; time: number};
declare global {
  var recapCapture: Image[] | undefined;
}

/** Example: a fixed wide crop also covers the narrow middle scene and blank margin. */
export async function screenBounds({page}: Probe) {
  const box = await page.locator('.term_active .xterm-screen').first().boundingBox();
  if (!box) throw new Error('Missing terminal bounds');
  const scale = await page.evaluate(() => devicePixelRatio);
  return {
    x: Math.round(box.x * scale),
    y: Math.round(box.y * scale),
    width: Math.round(box.width * scale),
    height: Math.round(box.height * scale)
  };
}

/** Example: a content-addressed image is stored once when captures repeat. */
export async function saveImage(destination: string, base64: string) {
  const png = Buffer.from(base64, 'base64');
  const hash = createHash('sha256').update(png).digest('hex');
  await writeFile(path.join(destination, `${hash}.png`), png);
  return hash;
}

/** Example: a stable reference uses the same pixel crop as paced frame delivery. */
export async function sample({app, page, destination}: Probe, rect: Rectangle) {
  await page.evaluate(
    () => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())))
  );
  const image = await app.evaluate(async ({BrowserWindow}, crop) => {
    const picture = await BrowserWindow.getAllWindows()[0].webContents.capturePage();
    return picture.crop(crop).toPNG().toString('base64');
  }, rect);
  return saveImage(destination, image);
}

/** Example: subscribe once per rate before submitting the first frame. */
export async function subscribe({app}: Probe, rect: Rectangle) {
  await app.evaluate(({BrowserWindow}, crop) => {
    const images: Image[] = [];
    globalThis.recapCapture = images;
    const start = performance.now();
    BrowserWindow.getAllWindows()[0].webContents.beginFrameSubscription(false, (image) => {
      images.push({time: performance.now() - start, base64: image.crop(crop).toPNG().toString('base64')});
    });
  }, rect);
}

/** Example: stop the subscription before a wrapping probe can contaminate the sample. */
export async function collect({app, destination}: Probe) {
  const images = await app.evaluate(({BrowserWindow}) => {
    BrowserWindow.getAllWindows()[0].webContents.endFrameSubscription();
    const frames = globalThis.recapCapture;
    globalThis.recapCapture = undefined;
    if (!frames) throw new Error('No active recap subscription');
    return frames;
  });
  return Promise.all(images.map(async ({time, base64}) => ({time, hash: await saveImage(destination, base64)})));
}
