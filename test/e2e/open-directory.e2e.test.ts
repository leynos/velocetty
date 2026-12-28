/**
 * @file Exercise filesystem inspection, the real openFile action, Redux and native PTY startup.
 * The fixture forwards the requested cwd across a transport double and checks
 * that even after the new session produces output no cd text is sent.
 */
import {expect, test} from 'bun:test';
import {execFileSync} from 'node:child_process';
import {mkdtempSync, realpathSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {z} from 'zod';
import {createRequire} from 'node:module';

test.skipIf(process.env.RUN_E2E !== '1')(
  'a directory open starts the PTY in that directory without input',
  async () => {
    const {openThroughStore, transportMock} = await import('../testUtils/open-path-action');
    const prefix = path.join(tmpdir(), "Open O'Brien ");
    const directory = realpathSync(mkdtempSync(prefix));
    try {
      await openThroughStore(directory);
      const launches = transportMock.emit.mock.calls.filter(([name]) => name === 'new');
      expect(launches).toHaveLength(1);
      const launch = z.object({cwd: z.string()}).parse(launches[0]?.[1]);
      const electron = z.string().parse(createRequire(import.meta.url)('electron'));
      const output = execFileSync(electron, ['test/e2e/open-directory-pty.mjs', launch.cwd], {
        env: {...process.env, ELECTRON_RUN_AS_NODE: '1'},
        encoding: 'utf8',
        timeout: 15_000
      });
      const uid = crypto.randomUUID();
      transportMock.emit('session add', {uid});
      transportMock.emit('session data', uid + output);
      expect(output).toContain(Buffer.from(directory).toString('base64'));
      expect(transportMock.emit.mock.calls.filter(([name]) => name === 'data')).toEqual([]);
    } finally {
      rmSync(directory, {recursive: true, force: true});
    }
  },
  20_000
);
