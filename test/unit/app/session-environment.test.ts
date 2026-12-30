/** @file Shell environment precedence, AppImage cleanup and synchronous read failures. */
import {expect, test} from 'bun:test';
import {createSessionEnvironment, type SessionEnvironmentPorts} from '../../../app/session-environment';

const portsFor = (overrides: Partial<SessionEnvironmentPorts> = {}): SessionEnvironmentPorts => ({
  sourceEnv: Object.freeze({PATH: '/usr/bin', LANG: 'inherited-locale'}),
  readShellEnv: () => ({}),
  readLocale: () => 'en-US',
  readProfileEnv: () => ({}),
  decorateEnv: (env) => env,
  cliDirectory: '/cli',
  defaultShell: '/platform-shell',
  productName: 'Velocetty',
  version: 'test-version',
  ...overrides
});

test('locale and terminal defaults replace inherited values before profile and plugin overrides', () => {
  const defaults = createSessionEnvironment('default', '/shell', portsFor());
  expect(defaults).toMatchObject({
    LANG: 'en_US.UTF-8',
    TERM: 'xterm-256color',
    COLORTERM: 'truecolor',
    TERM_PROGRAM: 'Velocetty',
    TERM_PROGRAM_VERSION: 'test-version'
  });
  const profiles: string[] = [];
  const profile = Object.freeze({
    LANG: 'profile-locale',
    TERM: 'profile-term',
    COLORTERM: 'profile-colour',
    TERM_PROGRAM: 'profile-program',
    TERM_PROGRAM_VERSION: 'profile-version'
  });
  const env = createSessionEnvironment(
    'work',
    '/shell',
    portsFor({
      readProfileEnv(name) {
        profiles.push(name);
        return profile;
      },
      decorateEnv: (base) => ({...base, DECORATED: base.TERM, TERM: 'plugin-term'})
    })
  );
  expect(profiles).toEqual(['work']);
  expect(env).toMatchObject({...profile, TERM: 'plugin-term', DECORATED: 'profile-term'});
  expect(profile).not.toHaveProperty('DECORATED');
});

test('AppImage shell reads and PATH cleanup require APPIMAGE and APPDIR together', () => {
  for (const pair of [{}, {APPIMAGE: '/image'}, {APPDIR: '/mount'}, {APPIMAGE: '/image', APPDIR: '/mount'}]) {
    const source = Object.freeze({PATH: '/mount/bin:/usr/bin:/mount/lib', ...pair});
    const shells: string[] = [];
    const env = createSessionEnvironment(
      'default',
      '/resolved/shell',
      portsFor({
        sourceEnv: source,
        readShellEnv(shell) {
          shells.push(shell);
          return source;
        }
      })
    );
    const bundled = Boolean('APPIMAGE' in pair && 'APPDIR' in pair);
    expect(shells).toEqual(bundled ? ['/resolved/shell'] : []);
    expect(env.PATH).toBe(bundled ? '/cli:/usr/bin' : source.PATH);
    expect(source.PATH).toBe('/mount/bin:/usr/bin:/mount/lib');
  }
});

test('AppImage adds the CLI directory when the cleaned shell environment has no PATH', () => {
  const sourceEnv = Object.freeze({APPIMAGE: '/image', APPDIR: '/mount'});
  const env = createSessionEnvironment('default', '/shell', portsFor({sourceEnv, readShellEnv: () => sourceEnv}));
  expect(env.PATH).toBe('/cli:');
});

test('AppImage uses the platform shell to discover environment for a direct SSH session', () => {
  const sourceEnv = Object.freeze({APPIMAGE: '/image', APPDIR: '/mount', PATH: '/mount/bin:/usr/bin'});
  const shells: string[] = [];
  const env = createSessionEnvironment(
    'work',
    '/usr/bin/ssh',
    portsFor({
      sourceEnv,
      defaultShell: '/bin/bash',
      readShellEnv(shell) {
        shells.push(shell);
        return sourceEnv;
      }
    }),
    'ssh'
  );

  expect(shells).toEqual(['/bin/bash']);
  expect(env.PATH).toBe('/cli:/usr/bin');
});

test('only the unchanged nonempty Electron GOOGLE_API_KEY is removed before decoration', () => {
  for (const [sourceKey, profileKey, expected] of [
    ['electron-key', undefined, undefined],
    ['electron-key', 'profile-key', 'profile-key'],
    ['electron-key', 'electron-key', undefined],
    [undefined, 'profile-key', 'profile-key'],
    ['', undefined, '']
  ]) {
    const sourceEnv = Object.freeze({GOOGLE_API_KEY: sourceKey});
    const decorated: NodeJS.ProcessEnv[] = [];
    const env = createSessionEnvironment(
      'default',
      '/shell',
      portsFor({
        sourceEnv,
        readProfileEnv: () => (profileKey === undefined ? undefined : {GOOGLE_API_KEY: profileKey}),
        decorateEnv(base) {
          decorated.push({...base});
          return base;
        }
      })
    );
    expect(env.GOOGLE_API_KEY).toBe(expected);
    expect(decorated[0]?.GOOGLE_API_KEY).toBe(expected);
    expect(sourceEnv.GOOGLE_API_KEY).toBe(sourceKey);
  }
});

test('host reads and decoration failures propagate unchanged', () => {
  for (const operation of ['readProfileEnv', 'readShellEnv', 'readLocale', 'decorateEnv'] as const) {
    const error = new Error(`failed ${operation}`);
    const fail = () => {
      throw error;
    };
    const ports = portsFor({sourceEnv: {APPIMAGE: '/image', APPDIR: '/mount'}, [operation]: fail});
    expect(() => createSessionEnvironment('default', '/shell', ports)).toThrow(error);
  }
});
