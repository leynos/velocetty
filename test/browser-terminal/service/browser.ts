/** @file Opt-in Playwright launcher for the disposable two-shell fixture. */
import {createServer} from 'node:http';
import {once} from 'node:events';
import {readFileSync} from 'node:fs';
import {chromium} from 'playwright';
import {launch} from './launcher';

const assets = new Map(
  ['/index.html', '/entry.css', '/entry.js'].map(
    (name) => [name, readFileSync('target/browser-terminal-v1' + name)] as const
  )
);
const http = createServer((request, response) => {
  const name = request.url ?? '';
  const bytes = assets.get(name);
  if (!bytes) return response.writeHead(404).end();
  response.setHeader(
    'Content-Type',
    new Map([
      ['/entry.css', 'text/css'],
      ['/entry.js', 'text/javascript']
    ]).get(name) ?? 'text/html'
  );
  response.end(bytes);
});
http.listen(0, '127.0.0.1');
await once(http, 'listening');
const address = http.address();
if (!(address instanceof Object)) throw new Error('No fixture address');
const origin = 'http://127.0.0.1:' + address.port;
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_BIN,
  headless: !process.argv.includes('--interactive')
});
const {bootstrap, stop} = await launch(origin);
async function close() {
  stop();
  http.close();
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
  console.log('Both browser terminals received a live prompt');
  if (process.argv.includes('--interactive')) await page.waitForEvent('close', {timeout: 0});
} finally {
  await close();
}
