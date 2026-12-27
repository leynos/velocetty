/** @file Opt-in Playwright launcher for the disposable two-shell fixture. */
import {chromium} from 'playwright';
import {withSite} from './site';

await withSite(true, async (origin, bootstrap) => {
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_BIN,
    headless: !process.argv.includes('--interactive')
  });
  async function close() {
    await browser.close();
  }
  process.once('SIGTERM', close);
  process.once('SIGINT', close);
  try {
    const page = await browser.newPage();
    await page.addInitScript(
      ({grants, allowed}) => {
        if (Object.is(globalThis, globalThis.top) && location.origin === allowed) globalThis.fixtureGrants = grants;
      },
      {grants: bootstrap, allowed: origin}
    );
    await page.goto(origin + '/index.html');
    await page.waitForFunction(() => {
      const terms = globalThis.fixtureTerminals;
      return (
        terms.size === 2 &&
        [...terms.values()].every((term) => term.buffer.active.getLine(0)?.translateToString().includes('fixture>'))
      );
    });
    await page.getByRole('button', {name: 'Split'}).click();
    for (const session of ['A', 'B']) {
      await page.locator('section[aria-label="' + session + '"] .xterm').click();
      await page.keyboard.type('echo READY-' + session + "'-OK'");
      await page.keyboard.press('Enter');
      await page.waitForFunction((name) => {
        const buffer = globalThis.fixtureTerminals.get(name)?.buffer.active;
        return buffer?.getLine(1)?.translateToString(true) === 'READY-' + name + '-OK';
      }, session);
    }
    console.log('Both browser terminals received a live prompt');
    if (process.argv.includes('--interactive')) await page.waitForEvent('close', {timeout: 0});
  } finally {
    await close();
  }
});
