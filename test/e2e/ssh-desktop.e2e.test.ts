/** @file Exercise real window activation with an isolated session decorator that never starts SSH.
 * Electron drives desktop-opens and window-activation through to the decorated session factory.
 */
import {expect, test} from 'bun:test';
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {_electron, type ElectronApplication} from 'playwright';
import {createIsolatedE2EEnvironment, resolveLaunchConfig, waitForRendererReady} from './electron-e2e-helpers';

const launchTest = process.env.RUN_E2E === '1' ? test : test.skip;

// The main plug-in records launch arguments at the PTY factory boundary.
// Use Session defaults on each call, even when a plug-in reload resets module state.
const recorder = `
exports.decorateSessionClass=Session=>class RecordingSession extends Session {
 constructor(options){
   const {kind,shell,shellArgs}=options;
   if(kind==='ssh'&&shellArgs.at(-1)==='offline.invalid'){
     require('node:fs').appendFileSync(process.env.VELOCETTY_TEST_ATTEMPTS,'attempt');
     throw new Error('Unavailable');
   }
   super({...options,kind:'shell',shell:undefined,shellArgs:undefined});
   this.recordedLaunch={kind:kind??'local',shell,shellArgs};
 }
};
`;

async function seed(profile: Awaited<ReturnType<typeof createIsolatedE2EEnvironment>>) {
  const name = 'record-ssh';
  const configDir = path.join(profile.velocettyConfigDir, 'plugins', 'local', name);
  await profile.seedFile({
    configDir: profile.velocettyConfigDir,
    fileName: 'config.json5',
    contents: JSON.stringify({config: {autoUpdatePlugins: false}, plugins: [], localPlugins: [name]})
  });
  await profile.seedFile({
    configDir,
    fileName: 'package.json',
    contents: JSON.stringify({name, version: '1.0.0', main: 'index.js'})
  });
  await profile.seedFile({configDir, fileName: 'index.js', contents: recorder});
}

async function launches(application: ElectronApplication) {
  return application.evaluate(({BrowserWindow}) => {
    const sessions: {recordedLaunch?: {kind: string; shell: string; shellArgs: string[]}}[] = [
      ...BrowserWindow.getAllWindows()[0].sessions.values()
    ];
    return sessions.map((session) => session.recordedLaunch);
  });
}

async function activate(application: ElectronApplication, url: string) {
  await application.evaluate(({app}, link) => {
    // SAFETY: The synthetic event supplies the only method consumed by open-url.
    app.emit('open-url', {preventDefault() {}} as Electron.Event, link);
  }, url);
}

// macOS receives URLs via open-url and intentionally ignores startup argv.
const coldUrls = ['ssh://example.invalid/path'];
if (process.platform !== 'darwin') coldUrls.push('ssh://offline.invalid');

for (const url of coldUrls) {
  launchTest(
    `cold ${url} leaves one local terminal and later requests reach the session factory once`,
    async () => {
      const profile = await createIsolatedE2EEnvironment();
      try {
        await seed(profile);
        const attempts = path.join(profile.tempHome, 'attempts');
        const {pathToBinary, launchArgs} = resolveLaunchConfig();
        const application = await _electron.launch({
          executablePath: pathToBinary,
          args: [...launchArgs, url],
          env: {...profile.env, RUN_E2E: '1', VELOCETTY_TEST_ATTEMPTS: attempts}
        });
        try {
          const page = await application.firstWindow();
          await waitForRendererReady(page, 45_000);
          await page.locator('.xterm').first().waitFor({state: 'visible'});
          // A local shell alone cannot distinguish a rejected URL from a failed launch.
          if (url === 'ssh://offline.invalid') expect(await readFile(attempts, 'utf8')).toBe('attempt');
          expect(await launches(application)).toEqual([expect.objectContaining({kind: 'local'})]);
          await activate(application, 'ssh://example.invalid/path');
          await activate(application, 'ssh://offline.invalid');
          expect(await launches(application)).toHaveLength(1);
          await activate(application, 'ssh://alice@host.invalid:2222');
          const records = await launches(application);
          expect(records).toHaveLength(2);
          expect(records[1]).toEqual({
            kind: 'ssh',
            shell: expect.stringMatching(/[/\\]ssh(?:\.exe)?$/),
            shellArgs: ['-l', 'alice', '-p', '2222', 'host.invalid']
          });
        } finally {
          await application.close();
        }
      } finally {
        await profile.cleanup();
      }
    },
    90_000
  );
}
