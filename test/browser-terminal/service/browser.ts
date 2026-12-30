/** @file Opt-in Playwright launcher for the disposable two-shell fixture. */
import {createServer} from 'node:http';
import {once} from 'node:events';
import {readFileSync} from 'node:fs';
import {chromium} from 'playwright';
import {launch} from './launcher';
import {trace} from './trace';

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
let closing: Promise<void> | undefined;
function close(): Promise<void> {
  if (closing) return closing;
  closing = (async () => {
    const errors: unknown[] = [];
    try {
      await stop();
    } catch (error) {
      errors.push(error);
    }
    try {
      await browser.close();
    } catch (error) {
      errors.push(error);
    }
    try {
      await new Promise<void>((resolve, reject) => {
        http.close((error) => (error ? reject(error) : resolve()));
      });
    } catch (error) {
      errors.push(error);
    }
    if (errors.length > 0) throw new AggregateError(errors, 'Failed to close the browser PTY fixture');
  })();
  return closing;
}
function handleSignal() {
  void close().catch((error: unknown) => {
    console.error('Failed to stop the browser PTY fixture', error);
    process.exitCode = 1;
  });
}
process.once('SIGTERM', handleSignal);
process.once('SIGINT', handleSignal);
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
  await page.locator('section[aria-label="A"] .xterm').click();
  await page.keyboard.insertText(trace.command);
  await page.keyboard.press('Enter');
  await page.waitForFunction(
    ({session, sentinel}) => {
      const terminal = globalThis.fixtureTerminals.get(session);
      if (!terminal) return false;
      for (let index = 0; index < terminal.buffer.active.length; index += 1) {
        const line = terminal.buffer.active.getLine(index);
        if (!line) continue;
        const start = line.translateToString().indexOf(sentinel);
        if (start === -1) continue;
        // The sentinel begins with one unstyled é cell before the red DONE.
        return [1, 2, 3, 4].every((offset) => {
          const cell = line.getCell(start + offset);
          return cell?.isFgPalette() && cell.getFgColor() === 1;
        });
      }
      return false;
    },
    {session: 'A', sentinel: trace.sentinel},
    {timeout: 10_000}
  );
  console.log('The browser consumed the shared split UTF-8 and ANSI trace');
  if (process.argv.includes('--interactive')) await page.waitForEvent('close', {timeout: 0});
} finally {
  await close();
}
