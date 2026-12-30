/**
 * @file Report the working directory inherited by a real PTY child before input.
 * The parent runs under Electron for node-pty ABI compatibility. Its child uses
 * a script file so Windows does not have to quote a multiline evaluation string.
 */
import {createRequire} from 'node:module';
import {readFileSync, writeFileSync, writeSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import path from 'node:path';

const marker = 'inherited-cwd.txt';

/** Example: this worker writes into the current directory without receiving the expected path. */
function reportDirectory() {
  writeFileSync(process.argv[3], process.cwd(), {flag: 'wx'});
  console.log('Directory recorded');
}

function probe(directory) {
  const requireFromApp = createRequire(new URL('../../app/package.json', import.meta.url));
  const {spawn} = requireFromApp('node-pty');
  const child = spawn(
    process.execPath,
    [fileURLToPath(import.meta.url), '--report-directory', path.join(directory, marker)],
    {
      cwd: directory,
      env: {...process.env, ELECTRON_RUN_AS_NODE: '1'}
    }
  );
  // Drain output, but use the file to avoid a race with ConPTY's final data event.
  child.onData(() => {});
  const deadline = setTimeout(() => {
    child.kill();
    throw new Error('PTY did not exit after reporting its directory');
  }, 10_000);
  child.onExit(({exitCode}) => {
    clearTimeout(deadline);
    const contents = readFileSync(path.join(directory, marker), 'utf8');
    writeSync(1, Buffer.from(contents).toString('base64'));
    // The probe owns the disposable PTY. Windows may keep pipe handles open
    // after the child exits. All required output has been written synchronously.
    // oxlint-disable-next-line unicorn/no-process-exit -- Finish the one-shot Electron helper.
    process.exit(exitCode);
  });
}

if (process.argv[2] === '--report-directory') reportDirectory();
else probe(process.argv[2]);
