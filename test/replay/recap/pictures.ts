/** @file Sample Electron's compositor without writing files or using a process-wide registry. */
import type {Probe} from '../launch';
import type {Rectangle} from 'electron';

type Image = {base64: string; time: number};
type Source = {now: () => number; begin: (accept: (base64: string) => void) => void; end: () => void};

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

/** Example: a stable reference uses the same pixel crop as paced frame delivery. */
export async function sample(settle: () => Promise<void>, capture: () => Promise<string>) {
  await settle();
  return capture();
}

/** Example: subscribe to a single local buffer for one rate, then return its stop handle. */
export function subscribe({now, begin, end}: Source) {
  const images: Image[] = [];
  const start = now();
  begin((base64) => images.push({time: now() - start, base64}));
  return {
    stop: () => {
      end();
      return images;
    }
  };
}

/** Example: collection ends the subscription before destructive wrap checks. */
export function collect(session: ReturnType<typeof subscribe>) {
  return session.stop();
}

/** Example: read one stable reference at the full terminal crop. */
export function referenceImage({app, page}: Probe, rect: Rectangle) {
  return sample(
    () =>
      page.evaluate(
        () => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())))
      ),
    () =>
      app.evaluate(async ({BrowserWindow}, crop) => {
        const picture = await BrowserWindow.getAllWindows()[0].webContents.capturePage();
        return picture.crop(crop).toPNG().toString('base64');
      }, rect)
  );
}

/** Example: openCapture(probe,rect) keeps source and clock inside the Electron process. */
export async function openCapture({app}: Probe, rect: Rectangle) {
  const source = await app.evaluateHandle(({BrowserWindow}, crop) => {
    const contents = BrowserWindow.getAllWindows()[0].webContents;
    return {
      now: () => performance.now(),
      begin: (accept: (base64: string) => void) =>
        contents.beginFrameSubscription(false, (image) => accept(image.crop(crop).toPNG().toString('base64'))),
      end: () => contents.endFrameSubscription()
    };
  }, rect);
  try {
    return await source.evaluateHandle(subscribe);
  } finally {
    await source.dispose();
  }
}
