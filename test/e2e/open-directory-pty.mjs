/**
 * @file Run the cwd probe with Electron's node-pty ABI, without a graphical desktop.
 * The child reports the directory inherited at spawn, before any interactive command.
 */
import {createRequire} from 'node:module';

const requireFromApp = createRequire(new URL('../../app/package.json', import.meta.url));
const {spawn} = requireFromApp('node-pty');
const child = spawn(process.execPath, ['-e', 'console.log(Buffer.from(process.cwd()).toString("base64"))'], {
  cwd: process.argv[2],
  cols: 2048,
  rows: 24,
  env: {...process.env, ELECTRON_RUN_AS_NODE: '1'}
});
let output = '';
child.onData((chunk) => {
  output += chunk;
});
child.onExit(({exitCode}) => {
  process.exitCode = exitCode;
  process.stdout.write(output);
});
