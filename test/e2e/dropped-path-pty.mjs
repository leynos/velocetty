/** @file Submit a drop through the Electron ABI build of node-pty from Bash into nested PowerShell.
 * After bun run build, run ELECTRON_RUN_AS_NODE=1 node_modules/electron/dist/electron test/e2e/dropped-path-pty.mjs on Linux.
 */
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {setTimeout as delay} from 'node:timers/promises';
import {execFileSync} from 'node:child_process';
import {createSessionInputHandler} from '../../dist/app/ui/session-input.js';
import {linuxForeground} from '../../dist/app/utils/linux-foreground.js';

const requireFromApp = createRequire(new URL('../../app/package.json', import.meta.url));
const {spawn} = requireFromApp('node-pty');
const filename = "Archive O'Brien ‘a’ ‚b‛ $name `end";
const link = "https://example.org/O'Brien?a=1&b=$name;more";
const input = JSON.stringify(['refused\r', filename]);
const messages = JSON.parse(
  execFileSync('bun', ['test/e2e/dropped-path-renderer.mjs', input, link], {encoding: 'utf8'})
);
assert.equal(messages.length, 3);
const [refused, pathDrop, webDrop] = messages;
const pty = spawn('/bin/bash', ['--noprofile', '--norc'], {cols: 160, rows: 25, env: {...process.env, TERM: 'dumb'}});
const session = {shell: '/bin/bash', pty, write: (data) => pty.write(data)};
const reports = [];
const receive = createSessionInputHandler({
  sessions: new Map([['target', session]]),
  platform: process.platform,
  foregroundExecutable: linuxForeground,
  now: () => 0,
  record: () => assert.fail('Untimed drop reported a latency'),
  report: (reason) => reports.push(reason)
});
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
  // Supply redirected stdin without putting the forwarding helper in the
  // shell's foreground group. PowerShell otherwise queries the cursor.
  pty.write('stty -echo; pwsh -NoProfile -NoLogo -NonInteractive -Command - < <(setsid cat)\r');
  await waitUntil(() => pty.process.endsWith('pwsh'), 'PowerShell did not own the foreground PTY');

  pty.write('function Read-Drop { ConvertTo-Json -Compress -InputObject $args }; Read-Drop ');
  receive(refused);
  receive(pathDrop);
  receive(webDrop);
  assert.deepEqual(reports, ['control-character', 'uncertain-boundary']);
  receive({uid: 'target', data: '\r'});
  await waitUntil(() => output.includes(JSON.stringify([filename])), 'PowerShell did not receive one literal argument');
  receive({uid: 'target', data: 'Read-Drop '});
  receive(webDrop);
  receive({uid: 'target', data: '\r'});
  await waitUntil(() => output.includes(JSON.stringify([link])), 'PowerShell did not receive one literal web URL');
} finally {
  pty.kill();
}

// Keep Bash alive after PowerShell exits so it remains the group leader.
const reader = spawn(
  '/bin/bash',
  [
    '--noprofile',
    '--norc',
    '-c',
    "pwsh -NoProfile -NoLogo -NonInteractive -Command 'Write-Output READY; [Console]::ReadLine()'; :"
  ],
  {cols: 160, rows: 25, env: {...process.env, TERM: 'dumb'}}
);
let banner = '';
reader.onData((data) => {
  banner = (banner + data).slice(-256);
});
try {
  await waitUntil(() => banner.includes('READY'), 'Shared-group PowerShell did not start');
  assert.throws(() => linuxForeground(reader.pid), /Ambiguous foreground reader/u);
} finally {
  reader.write('\r');
  reader.kill();
}
