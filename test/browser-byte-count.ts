/** @file Run the #335 offline checks with byte accounting on each delivered frame. */
import {cpSync, mkdirSync, mkdtempSync, symlinkSync} from 'node:fs';
import path from 'node:path';

const fixture = process.argv[2];
if (!fixture) throw new Error('Pass the checkout containing test/browser-terminal');
mkdirSync('target', {recursive: true});
const cwd = mkdtempSync(path.resolve('target/byte-replay-'));
const source = path.join(cwd, 'test/browser-terminal');
cpSync(path.resolve(fixture, 'test/browser-terminal'), source, {recursive: true});
for (const name of ['app', 'lib', 'shared', 'node_modules'])
  symlinkSync(path.resolve(name), path.join(cwd, name), 'dir');

// Instrument a private copy so neither checkout needs a production test hook.
const session = path.join(source, 'session.ts');
const original = await Bun.file(session).text();
const write = 'surface.write(event.bytes,';
if (original.split(write).length !== 2) throw new Error('Expected one fixture write site');
const check = `const length = utf8ByteLength(new TextDecoder('utf-8', {fatal: true}).decode(event.bytes));
    if (length !== event.bytes.byteLength) throw new Error('Replay byte count mismatch');
    `;
await Bun.write(
  session,
  `import {utf8ByteLength} from '../../shared/src/utf8-byte-length';\n${original.replace(write, check + write)}`
);

for (const script of ['build.ts', 'check.ts']) {
  const result = Bun.spawn(['bun', path.join(source, script)], {cwd, stdout: 'inherit', stderr: 'inherit'});
  if ((await result.exited) !== 0) throw new Error(`Offline byte replay failed in ${script}`);
}
