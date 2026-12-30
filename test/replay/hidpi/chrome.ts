/** @file Linux packaged chrome probe. Example: HIDPI_EXECUTABLE=… bun test/replay/hidpi/chrome.ts "$OUT" x11 */
import {mkdir, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {_electron, type ElectronApplication, type Page} from 'playwright';
import {tab, titleCheck} from './chrome-title';
import {createIsolatedE2EEnvironment, waitForRendererReady} from '../../e2e/electron-e2e-helpers';
import {waitForCondition} from '../../e2e/terminal-restore-probe';
import {divider, geometry, menuCheck, settingsCheck, splitCheck, snapshot, openSurface, setup} from './chrome-surfaces';
import {inspectWindow, observeWayland} from './display';
import {lookup} from './xprop';
import {electronWindowEvaluationPort} from './display-query';
import {paint} from './frame';
import {digest} from './raster';

const [directory, backend] = process.argv.slice(2);
const binary = process.env.HIDPI_EXECUTABLE;
const scale = process.env.HIDPI_FORCE_SCALE;
if (!binary || !directory || !['default', 'x11', 'wayland'].includes(backend))
  throw new Error('Set HIDPI_EXECUTABLE and supply a new directory and default|x11|wayland');
if (scale && !['1', '1.25', '1.5', '1.75', '2', '2.5'].includes(scale)) throw new Error('Unsupported synthetic scale');
const args = [
  ...(backend === 'default' ? [] : [`--ozone-platform=${backend}`]),
  ...(scale ? [`--force-device-scale-factor=${scale}`] : [])
];
const save = (name: string, content: Buffer | string) => writeFile(path.join(directory, name), content, {flag: 'wx'});
const title = 'HiDPI 0123 Il1';
const fixture = `printf '\\033]0;${title}\\007\\033[?25l'; printf 'row %03d\\r\\n' {1..100}; read -r line`;
const config = (light: boolean) =>
  JSON.stringify({
    config: {
      shell: '/bin/bash',
      shellArgs: ['--noprofile', '--norc', '-c', fixture],
      fontFamily: 'DejaVu Sans Mono',
      fontSize: 14,
      uiFontFamily: light ? 'DejaVu Serif' : 'DejaVu Sans',
      webGLRenderer: false,
      foregroundColor: light ? '#111111' : '#fff',
      backgroundColor: light ? '#eeeeee' : '#000',
      borderColor: light ? '#557799' : '#333'
    },
    plugins: [],
    localPlugins: []
  });
const fixtureId = digest(Buffer.from(config(false)));
async function changeTheme(app: ElectronApplication, page: Page, configPath: string) {
  await writeFile(configPath, config(true));
  await waitForCondition(
    async () => {
      const sample = await geometry(page, tab);
      return sample.font.includes('DejaVu Serif');
    },
    10_000,
    'Font did not reload'
  );
  await snapshot({app, page, save}, 'light');
  const light = await geometry(page, tab);
  const theme = await geometry(page, divider);
  if (theme.background !== 'rgb(85, 119, 153)') throw new Error('Border colour did not reload');
  return {light, theme};
}

async function openTabs(app: ElectronApplication) {
  const protocol = observeWayland(app.process().stderr);
  const page = await app.firstWindow();
  await waitForRendererReady(page, 30_000);
  await app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows()[0].setContentSize(900, 600));
  await page.locator('.xterm-helper-textarea').first().focus();
  await openSurface({app, page}, 'tab');
  await page.locator('header li').nth(1).waitFor({state: 'visible', timeout: 10_000});
  await page.locator(tab).filter({hasText: title}).first().waitFor({state: 'visible', timeout: 10_000});
  const first = page.locator('header li').first();
  await waitForCondition(
    async () => {
      if (!(await first.evaluate((node) => node.matches(':hover')))) await first.hover({timeout: 3000});
      return first.locator('button').evaluate((node) => getComputedStyle(node).opacity === '1');
    },
    10_000,
    'Close button not visible'
  );
  await paint(page);
  const window = await inspectWindow(electronWindowEvaluationPort(app), protocol, lookup);
  if (scale && Number(scale) !== window.scaleFactor)
    throw new Error(`Unsupported requested scale ${scale}, display reported ${window.scaleFactor}`);
  return {page, window};
}

async function run(app: ElectronApplication, configPath: string) {
  const {page, window} = await openTabs(app);
  const header = await geometry(page, 'header > div button svg');
  const close = await geometry(page, 'header li button svg');
  const tabStyle = await geometry(page, 'header li');
  const trial = {app, page, save};
  const typography = await titleCheck({
    ...trial,
    display: window,
    fixtureId,
    reference: process.env.HIDPI_REFERENCE_1X
  });
  const terminal = await geometry(page, '.term_active .xterm-viewport');
  if (terminal.scrollHeight <= terminal.clientHeight) throw new Error('Terminal fixture did not scroll');
  const menu = await menuCheck(trial);
  const split = await splitCheck(trial);
  const settings = await settingsCheck(trial);
  const restored = await geometry(page, divider);
  if (Math.abs(restored.box.x - split.focused.box.x) > 1) throw new Error('Split position changed during restore');
  const {light, theme} = await changeTheme(app, page, configPath);
  return {
    backend,
    setup,
    scale,
    window,
    header,
    close,
    tabStyle,
    title: typography,
    terminal,
    menu,
    split,
    settings,
    restored,
    theme,
    light
  };
}

await mkdir(directory);
const profile = await createIsolatedE2EEnvironment();
try {
  const configPath = await profile.seedFile({
    configDir: profile.velocettyConfigDir,
    fileName: 'config.json5',
    contents: config(false)
  });
  const app = await _electron.launch({
    executablePath: path.resolve(binary),
    args,
    env: {...profile.env, LANG: 'C.UTF-8', SHELL: '/bin/bash', WAYLAND_DEBUG: 'client'},
    cwd: profile.tempHome
  });
  try {
    const report = await run(app, configPath);
    await save('report.json', JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report));
  } finally {
    await app.close();
  }
} finally {
  await profile.cleanup();
}
