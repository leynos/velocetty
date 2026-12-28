/**
 * @file Run the cwd probe with Electron's node-pty ABI, without a graphical desktop.
 * The child reports the directory inherited at spawn, before any interactive command.
 * Keep it alive until the reader sees the whole marker, so the test exercises
 * live PTY output independently of ConPTY's exit notification.
 */
import {createRequire} from 'node:module';
import {writeSync} from 'node:fs';

const requireFromApp = createRequire(new URL('../../app/package.json', import.meta.url));
const {spawn} = requireFromApp('node-pty');
const script = [
  "const cwd = Buffer.from(process.cwd()).toString('base64');",
  "console.log('CWD[' + cwd + ']');",
  'setTimeout(() => process.exit(1), 10000);'
].join('\n');
const child = spawn(process.execPath, ['-e', script], {
  cwd: process.argv[2],
  cols: 2048,
  rows: 24,
  env: {...process.env, ELECTRON_RUN_AS_NODE: '1'}
});

let output = '';
let received = false;
const deadline = setTimeout(() => {
  process.stderr.write('Timed out waiting for the PTY directory marker.\n');
  child.kill();
  throw new Error('No PTY directory marker');
}, 12_000);
child.onData((chunk) => {
  if (received) return;
  output += chunk;
  const marker = /CWD\[([a-zA-Z0-9+/]+=*)\]/u.exec(output);
  if (!marker) return;
  received = true;
  clearTimeout(deadline);
  writeSync(1, marker[1]);
  child.kill();
  // The test owns this disposable terminal. Do not leave the probe waiting
  // indefinitely for a Windows pipe handle after collecting the result.
  // oxlint-disable-next-line unicorn/no-process-exit -- Bound the lifetime of this disposable Electron test helper.
  setTimeout(() => process.exit(0), 1000).unref();
});
child.onExit(() => {
  clearTimeout(deadline);
  if (!received) {
    process.stderr.write('The PTY exited before reporting its directory.\n');
    process.exitCode = 1;
  }
});
