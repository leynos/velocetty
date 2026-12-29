/** @file Shared native-size captures for the terminal and chrome probes. */
import type {ElectronApplication, Page} from 'playwright';

/** Example: await paint(page) waits for fonts and a complete paint cycle. */
export async function paint(page: Page) {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
  });
}

/** Example: captureFrame(app, page) returns a lossless physical-pixel PNG. */
export async function captureFrame(app: ElectronApplication, page: Page) {
  await paint(page);
  // CDP page screenshots normalize the Linux renderer's historical 1.2 zoom.
  const encoded = await app.evaluate(async ({BrowserWindow}) => {
    const image = await BrowserWindow.getAllWindows()[0].webContents.capturePage();
    return image.toPNG({scaleFactor: Math.max(...image.getScaleFactors())}).toString('base64');
  });
  return Buffer.from(encoded, 'base64');
}
