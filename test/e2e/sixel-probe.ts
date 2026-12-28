/**
 * @file Exercise the CSP renderer through documented session output and a native PTY.
 * Read only the public terminal bounds and composited pixels. No terminal objects,
 * add-ons, renderer subscriptions or application configuration are patched.
 */
import {setTimeout as delay} from 'node:timers/promises';
import type {ElectronApplication, Page} from 'playwright';
import type {createIsolatedE2EEnvironment} from './electron-e2e-helpers';
import {hasSixelTile, sixelTile, type SixelRoute} from './sixel-tile';

type Home = Awaited<ReturnType<typeof createIsolatedE2EEnvironment>>;

/** Example: seedSixelShell(home) gives the isolated session a deterministic response to Enter. */
export async function seedSixelShell(home: Home) {
  if (process.platform === 'win32') return;
  const script = await home.seedFile({
    configDir: home.tempHome,
    fileName: 'sixel.mjs',
    contents: `process.stdin.on('data', () => process.stdout.write(${JSON.stringify(sixelTile('pty'))}));`
  });
  await home.seedFile({
    configDir: home.velocettyConfigDir,
    fileName: 'config.json5',
    contents: JSON.stringify({config: {shell: process.execPath, shellArgs: [script]}})
  });
}

// ConPTY can consume device control strings. Exercise the documented UID-prefixed
// 'session data' event on every host, independently of the native input check.
async function sendRendererTile(app: ElectronApplication) {
  await app.evaluate(({app}, tile) => {
    const [window] = app.getWindows();
    if (!window || window.sessions.size !== 1) throw new Error('Expected one isolated session');
    const [uid] = Array.from(window.sessions.keys(), String);
    if (!/^[a-f0-9-]{36}$/i.test(uid)) throw new Error('Missing session identifier');
    window.rpc.emit('session data', uid + tile);
  }, sixelTile('renderer'));
}

type Clip = {x: number; y: number; width: number; height: number};

async function readTile(app: ElectronApplication, page: Page, clip: Clip, route: SixelRoute) {
  const png = await page.screenshot({clip, scale: 'css', timeout: 3000});
  const bitmap = await app.evaluate(
    ({nativeImage}, encoded) =>
      nativeImage.createFromDataURL(`data:image/png;base64,${encoded}`).toBitmap().toString('base64'),
    png.toString('base64')
  );
  return hasSixelTile(Buffer.from(bitmap, 'base64'), clip.width, route);
}

async function observeTile(route: SixelRoute, send: () => Promise<void>, visible: () => Promise<boolean>) {
  if (await visible()) throw new Error(`Unexpected ${route} tile before sixel output`);
  // The asynchronous decoder can miss the first frame during startup.
  for (let attempt = 0; attempt < 12; attempt++) {
    await send();
    await delay(150);
    if (await visible()) return;
  }
  throw new Error(`Missing ${route} sixel tile in the terminal screenshot`);
}

/** Example: observeSixelOutput(app, page) checks both colour blocks before accepting the frame. */
export async function observeSixelOutput(app: ElectronApplication, page: Page) {
  const screen = page.locator('.xterm-screen').first();
  await screen.waitFor({state: 'visible', timeout: 10_000});
  const box = await screen.boundingBox();
  if (!box) throw new Error('Missing terminal screen bounds');
  const clip = {x: Math.floor(box.x), y: Math.floor(box.y), width: 128, height: 96};
  await observeTile(
    'renderer',
    () => sendRendererTile(app),
    () => readTile(app, page, clip, 'renderer')
  );
  if (process.platform === 'win32') return;
  await screen.click();
  await observeTile(
    'pty',
    () => page.keyboard.press('Enter'),
    () => readTile(app, page, clip, 'pty')
  );
}

/** Example: verifySixelOutput(page, paint) rejects a decoder failure even if a later frame paints. */
export async function verifySixelOutput(page: Pick<Page, 'pageErrors'>, paint: () => Promise<void>) {
  await paint();
  // Playwright retains pageerror events from before firstWindow() resolves
  // as well as errors from earlier retries. Console messages omit these.
  const errors = await page.pageErrors();
  if (errors.length > 0) throw errors[0];
}
