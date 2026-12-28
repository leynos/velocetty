/** @file Submit a drop through the Electron ABI build of node-pty from Bash into nested PowerShell.
 * Run ELECTRON_RUN_AS_NODE=1 node_modules/electron/dist/electron test/e2e/dropped-path-pty.mjs on Linux.
 */
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {setTimeout as delay} from 'node:timers/promises';
import {submitDroppedPath} from '../../app/utils/shell-literal.ts';

const requireFromApp = createRequire(new URL('../../app/package.json', import.meta.url));
const {spawn} = requireFromApp('node-pty');
const pty = spawn('/bin/bash', ['--noprofile', '--norc'], {cols: 160, rows: 25, env: {...process.env, TERM: 'dumb'}});
const session = {shell: '/bin/bash', pty, write: (data) => pty.write(data)};
const filename = "Archive O'Brien ‘a’ ‚b‛ $name `end";
let output = '';
pty.onData((text) => {
  output = (output + text).slice(-8192);
});

async function waitUntil(predicate, message) {
  const deadline = performance.now() + 15_000;
  while (!predicate()) {
    assert.ok(performance.now() < deadline, message);
    await delay(25);
  }
}

try {
  // Redirect stdin so PowerShell accepts a line without an interactive cursor query.
  pty.write('stty -echo; pwsh -NoProfile -NoLogo -NonInteractive -Command - < <(cat)\r');
  await waitUntil(() => pty.process.endsWith('pwsh'), 'PowerShell did not own the foreground PTY');

  pty.write('function Read-Drop { ConvertTo-Json -Compress -InputObject $args }; Read-Drop ');
  assert.equal(submitDroppedPath(session, 'refused\r'), false);
  assert.equal(submitDroppedPath(session, filename), true);
  pty.write('\r');
  await waitUntil(() => output.includes(JSON.stringify([filename])), 'PowerShell did not receive one literal argument');
} finally {
  pty.kill();
}
