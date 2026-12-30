/**
 * @file Exercise the built clipboard reader and resolver with real shell PTYs.
 *
 * Run only through clipboard-paste.e2e.test.ts under xvfb-run. This fixture
 * reads dist/app/utils clipboard modules, then pastes an isolated Electron
 * clipboard's file URIs into real Bash and PowerShell sessions.
 */
import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {pathToFileURL} from 'node:url';
import {app, clipboard, ClipboardItem} from 'electron';
import {resolveFileArguments} from '../../dist/app/utils/clipboard-arguments.js';
import {readClipboardSnapshot} from '../../dist/app/utils/clipboard-paths.js';
import {linuxForeground} from '../../dist/app/utils/linux-foreground.js';

const requireFromApp = createRequire(new URL('../../app/package.json', import.meta.url));
const {spawn} = requireFromApp('node-pty');
const files = ["O'Brien $name `end", 'second ‘quoted’'].map((name) => path.join(process.env.HOME, name));

async function waitUntil(predicate, message) {
  const deadline = performance.now() + 10_000;
  while (!predicate()) {
    assert.ok(performance.now() < deadline, message);
    await delay(25);
  }
}

async function pasteIntoShell() {
  const pty = spawn('/bin/bash', ['--noprofile', '--norc'], {cols: 200, rows: 25, env: {...process.env, TERM: 'dumb'}});
  const exited = new Promise((resolve) => pty.onExit(resolve));
  const session = {shell: '/bin/bash', pty, write: (text) => pty.write(text)};
  let output = '';
  pty.onData((text) => {
    output = (output + text).slice(-8192);
  });
  const paste = async () => {
    const result = await resolveFileArguments(
      {
        read: () => readClipboardSnapshot(clipboard),
        sessionFor: () => session,
        isLive: () => true,
        platform: process.platform,
        foregroundExecutable: linuxForeground
      },
      'target'
    );
    assert.equal(result.kind, 'paths');
    session.write(result.text);
  };
  try {
    pty.write("stty -echo; printf 'ready-%s' now\r");
    await waitUntil(() => output.includes('ready-now'), 'Bash did not start');
    pty.write("printf '<%s>' ");
    await paste();
    pty.write('\r');
    await waitUntil(
      () => output.includes(files.map((file) => `<${file}>`).join('')),
      'Bash received different arguments'
    );
    // Keep the stdin helper outside the foreground group so the reader is unambiguous.
    pty.write('pwsh -NoProfile -NoLogo -NonInteractive -Command - < <(setsid cat)\r');
    await waitUntil(() => pty.process.endsWith('pwsh'), 'PowerShell did not start');
    pty.write('function Read-Paste { ConvertTo-Json -Compress -InputObject $args }; Read-Paste ');
    await paste();
    pty.write('\r');
    await waitUntil(() => output.includes(JSON.stringify(files)), 'PowerShell received different arguments');
  } finally {
    // Native exit callbacks must finish before Electron tears down N-API.
    pty.kill();
    await exited;
  }
}

assert.equal(process.env.ISOLATED_CLIPBOARD, '1');
app.once('ready', async () => {
  try {
    await clipboard.writeText('plain paste');
    assert.deepEqual(await readClipboardSnapshot(clipboard), {kind: 'no-file-list', text: 'plain paste'});
    await Promise.all(files.map((file) => writeFile(file, '', {flag: 'wx'})));
    const list = files.map((file) => pathToFileURL(file).href).join('\r\n');
    const enumerated = await clipboard.read();
    await clipboard.write([new ClipboardItem({'text/uri-list': list, 'text/plain': 'unused'})]);
    // Electron resolves getType lazily. Present the original enumeration to
    // the reader after changing the native clipboard, then return live items.
    let first = true;
    const changed = await readClipboardSnapshot({
      read: async () => {
        if (!first) return clipboard.read();
        first = false;
        return enumerated;
      }
    });
    assert.deepEqual(changed, {kind: 'clipboard-changed'});
    await pasteIntoShell();
    app.quit();
  } catch (error) {
    console.error(error);
    app.exit(1);
  }
});
