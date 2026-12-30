/** @file Measure rendered controls and exercise the Linux settings and split surfaces. */
import type {ElectronApplication, Page} from 'playwright';
import {waitForCondition} from '../../e2e/terminal-restore-probe';
import {captureFrame, paint} from './frame';
import {crop, physicalCrop} from './chrome-raster';
import {decodeInApp} from './codec';
import {type Pixels} from './raster';

/** The divider is the accessible separator in the currently displayed split. */
export const divider = 'hr[aria-label="Resize panes"]';
const search = 'section input[type="search"]';

/** Example: encode(app, crop(frame, box)) preserves device pixels. */
export async function encode(app: ElectronApplication, image: Pixels) {
  const png = await app.evaluate(
    ({nativeImage}, {width, height, data}) =>
      nativeImage.createFromBitmap(Buffer.from(data, 'base64'), {width, height}).toPNG().toString('base64'),
    {...image, data: image.data.toString('base64')}
  );
  return Buffer.from(png, 'base64');
}

/** Example: geometry(page, divider) records layout without reading terminal text. */
export async function geometry(page: Page, selector: string) {
  return page
    .locator(selector)
    .first()
    .evaluate((element) => {
      const style = getComputedStyle(element);
      const {x, y, width, height} = element.getBoundingClientRect();
      const ancestors = [];
      for (let node: Element | null = element; node; node = node.parentElement) {
        const {filter, transform, zoom} = getComputedStyle(node);
        if ([filter, transform].every((value) => value === 'none') && zoom === '1') continue;
        ancestors.push({filter, transform, zoom});
      }
      return {
        box: {x, y, width, height},
        dpr: devicePixelRatio,
        ancestors,
        font: style.fontFamily,
        size: style.fontSize,
        colour: style.color,
        background: style.backgroundColor,
        smoothing: style.getPropertyValue('-webkit-font-smoothing'),
        shadow: style.boxShadow,
        outline: style.outline,
        focused: element.matches(':focus-visible'),
        scrollHeight: element.scrollHeight,
        clientHeight: element.clientHeight,
        scrollbar: getComputedStyle(element, '::-webkit-scrollbar').width,
        border: style.borderBottomWidth
      };
    });
}

async function dividerBeyond(page: Page, x: number) {
  const handle = await geometry(page, divider);
  return handle.box.x > x;
}

export type Surfaces = {
  app: ElectronApplication;
  page: Page;
  save: (name: string, data: Buffer) => Promise<void>;
};

/** Example: snapshot(trial, 'settings') retains the complete native-size frame. */
export async function snapshot({app, page, save}: Surfaces, name: string) {
  const png = await captureFrame(app, page);
  await save(`${name}.png`, png);
  return decodeInApp(app, png);
}

// An unfocused WSLg window can receive DOM events while Electron refuses
// window commands. Opt in explicitly for layout-only measurements.
export const setup = process.env.HIDPI_CHROME_SETUP ?? 'shortcuts';
if (setup !== 'shortcuts' && setup !== 'rpc') throw new Error('Expected shortcuts or rpc for chrome setup');

const shortcuts = {tab: 'Control+Shift+T', split: 'Control+Shift+D', settings: 'Control+,'};

/** Example: openSurface(trial, 'split') invokes the same window request as pane:splitRight in RPC mode. */
export async function openSurface({app, page}: Pick<Surfaces, 'app' | 'page'>, target: keyof typeof shortcuts) {
  if (setup === 'shortcuts') return page.keyboard.press(shortcuts[target]);
  await app.evaluate(({BrowserWindow}, action) => {
    const {rpc} = BrowserWindow.getAllWindows()[0];
    if (action === 'tab') rpc.emit('termgroup add req', {});
    if (action === 'split') rpc.emit('split request vertical', {});
    if (action === 'settings') rpc.emit('settings open req', {keepThroughInitialSession: false});
  }, target);
}

/** Example: splitCheck(trial) verifies pointer drag and keyboard feedback on the same handle. */
export async function splitCheck(trial: Surfaces) {
  const {app, page, save} = trial;
  await page.locator('.term_active .xterm-helper-textarea').focus();
  await openSurface(trial, 'split');
  const handle = page.locator(divider);
  await handle.waitFor({state: 'visible', timeout: 10_000});
  await paint(page);
  const original = await geometry(page, divider);
  const {x, y, width, height} = original.box;
  if (Math.abs(width - 11) > 1 || height < 100) throw new Error('Collapsed split target');
  await page.mouse.move(x + width / 2, y + height / 2);
  await page.mouse.down();
  await page.mouse.move(x + width / 2 + 40, y + height / 2, {steps: 5});
  await page.mouse.up();
  await waitForCondition(() => dividerBeyond(page, x + 10), 5000, 'Split drag failed');
  await handle.focus();
  await page.keyboard.press('ArrowRight');
  await paint(page);
  const focused = await geometry(page, divider);
  if (!focused.focused || focused.shadow === 'none') throw new Error('Missing keyboard focus ring');
  const frame = await snapshot(trial, 'split');
  const box = physicalCrop({...focused.box, x: focused.box.x - 5, width: focused.box.width + 10}, focused.dpr);
  await save('focus.png', await encode(app, crop(frame, box)));
  return {original, focused};
}

/** Example: settingsCheck(trial) rejects tab chrome covering the settings panel. */
export async function settingsCheck(trial: Surfaces) {
  const {page} = trial;
  await openSurface(trial, 'settings');
  await page.locator(search).waitFor({state: 'visible', timeout: 10_000});
  await paint(page);
  const strip = await geometry(page, 'header nav');
  const field = await geometry(page, search);
  const panel = await geometry(page, 'section:has(input[type="search"])');
  if (!field.focused || panel.scrollHeight <= panel.clientHeight)
    throw new Error('Missing settings focus or scroll range');
  await snapshot(trial, 'settings');
  const overlap = strip.box.y + strip.box.height - panel.box.y;
  if (overlap > 1) throw new Error(`Settings obscured by ${overlap} CSS pixels of tabs`);
  await page.locator('header li').nth(1).click();
  await waitForCondition(() => dividerBeyond(page, 0), 5000, 'Split tab not restored');
  return {field, panel, strip, overlap};
}

/** Example: menuCheck(trial) rejects a profile menu clipped by its tab strip. */
export async function menuCheck(trial: Surfaces) {
  const {page} = trial;
  const trigger = page.getByRole('button', {name: 'New Tab', exact: true});
  await trigger.click();
  const item = page.getByRole('menuitem').first();
  await item.waitFor({state: 'visible', timeout: 5000});
  await snapshot(trial, 'menu');
  const visible = await item.evaluate((node) => {
    const rect = node.getBoundingClientRect();
    return node.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2));
  });
  if (!visible) throw new Error('The profile menu item is clipped');
  const menu = await geometry(page, '[role="menu"]');
  await trigger.press('Escape');
  await item.waitFor({state: 'hidden', timeout: 5000});
  return menu;
}
