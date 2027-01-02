/** @file Covers install, uninstall, and listing branches in CLI plugin APIs. */
import {USER_FILE_MAX_BYTES} from '@shared/config/bounded-file-policy';
import {expect, test} from 'bun:test';
import {isObject, isString} from '@shared/types/guards';

import JSON5 from 'json5';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

import {createCliApi, type CliApi} from '../../cli/api';

type ConfigData = {
  plugins: unknown;
  localPlugins: unknown;
};

type GotError = {
  statusCode?: number;
  message: string;
};

/**
 * Registry request options as `cli/api.ts` sends them.
 *
 * Matches the production client surface exactly, because a double's parameter
 * types are contravariant: anything wider would leave the recorded options
 * unable to stand in for the real request.
 */
type GotRequestOptions = {
  readonly responseType: 'json';
  readonly signal: AbortSignal | undefined;
  readonly timeout: {readonly request: number};
};

type CliHarnessOptions = {
  readonly appData?: string;
  readonly brokenLinkPaths?: Set<string>;
  readonly configData?: ConfigData;
  readonly env?: {
    APPDATA?: string;
    NODE_ENV?: string;
    XDG_CONFIG_HOME?: string;
  };
  readonly existingPaths?: Set<string> | null;
  readonly fsExistsSyncResult?: boolean;
  readonly fsReadFileSyncValue?: unknown;
  readonly gotError?: GotError | null;
  readonly gotVersions?: unknown;
  readonly hasReadFileSyncOverride?: boolean;
  readonly homeDirectory?: string;
  /**
   * Paths whose `stat` and `lstat` fail, so the probe reports a fault rather
   * than absence. `inaccessibleCode` picks the code, which defaults to
   * `EACCES`.
   */
  readonly inaccessibleCode?: string;
  readonly inaccessiblePaths?: Set<string>;
  readonly moduleDirectory?: string;
  readonly platform?: NodeJS.Platform;
  readonly registryUrl?: string;
};

type CliHarnessState = {
  brokenLinkPaths: Set<string>;
  configData: ConfigData;
  existingPaths: Set<string> | null;
  inaccessibleCode: string;
  inaccessiblePaths: Set<string>;
  fsExistsSyncResult: boolean;
  fsReadFileSyncCallCount: number;
  fsReadFileSyncValue: unknown;
  gotError: GotError | null;
  gotOptions: GotRequestOptions[];
  gotVersions: unknown;
  hasReadFileSyncOverride: boolean;
  requestedUrls: string[];
  savedConfigs: ConfigData[];
};

type CliHarness = {
  api: CliApi;
  state: CliHarnessState;
};

const TEST_DIRECTORY = path.dirname(fileURLToPath(import.meta.url));
const CLI_DIRECTORY = path.join(TEST_DIRECTORY, '..', '..', 'cli');

/** Narrows a parsed value to a config payload declaring both plugin lists. */
const isConfigPayload = (value: unknown): value is {plugins: unknown; localPlugins: unknown} =>
  isObject(value) && 'plugins' in value && 'localPlugins' in value;

/** Parses persisted config, failing on a payload without both plugin lists. */
const parseConfigData = (contents: string): ConfigData => {
  const value = JSON5.parse(contents);
  if (!isConfigPayload(value)) {
    throw new TypeError('Expected persisted config to contain plugins and localPlugins.');
  }
  return {plugins: value.plugins, localPlugins: value.localPlugins};
};

/** Node's stat calls throw for a missing entry rather than returning a value. */
const throwMissing = (candidatePath: string): never => {
  throw Object.assign(new Error(`ENOENT: no such file or directory, '${candidatePath}'`), {code: 'ENOENT'});
};

/** A fault carries the code the probe classifies, unlike `throwMissing`. */
const throwInaccessible = (candidatePath: string, code: string): never => {
  throw Object.assign(new Error(`${code}: cannot inspect '${candidatePath}'`), {code});
};

/** Stands in for `fs.Stats`: the probe checks only that the call succeeded. */
const PATH_ENTRY = {};

/** Answers one stat or lstat call: a fault, an entry, or genuine absence. */
const answerStat = (state: CliHarnessState, candidatePath: string, isPresent: boolean) => {
  if (state.inaccessiblePaths.has(candidatePath)) {
    return throwInaccessible(candidatePath, state.inaccessibleCode);
  }
  return isPresent ? PATH_ENTRY : throwMissing(candidatePath);
};

/** Produces the contents the harness was configured to read. */
const readConfigContents = (state: CliHarnessState): string => {
  state.fsReadFileSyncCallCount += 1;
  const contents = state.hasReadFileSyncOverride ? state.fsReadFileSyncValue : JSON.stringify(state.configData);
  if (!isString(contents)) {
    throw new TypeError('Expected the read-file override to be a string.');
  }
  return contents;
};

/**
 * Filesystem double backed by the harness state.
 *
 * The read result is asserted to be a string here rather than typed as one
 * upstream: `fsReadFileSyncValue` exists so a test can supply JSON5 containing
 * comments, and a non-string would be a broken fixture rather than a valid
 * case.
 */
const buildFsModule = (state: CliHarnessState) => {
  /** Answers the harness's existence check for one candidate path. */
  const pathExists = (candidatePath: string) =>
    state.existingPaths ? state.existingPaths.has(candidatePath) : state.fsExistsSyncResult;

  return {
    existsSync: pathExists,
    // A dangling symlink resolves for `lstat` but not for `stat`, which is the
    // distinction the probe relies on. A permission fault fails both calls.
    lstatSync: (candidatePath: string) =>
      answerStat(state, candidatePath, pathExists(candidatePath) || state.brokenLinkPaths.has(candidatePath)),
    readFileSync: (_target: string, _encoding: 'utf8') => readConfigContents(state),
    statSync: (candidatePath: string) => answerStat(state, candidatePath, pathExists(candidatePath)),
    writeFileSync: (_target: string, contents: string, _encoding: 'utf8') => {
      const parsed = parseConfigData(contents);
      state.savedConfigs.push(parsed);
      state.configData = parsed;
    }
  };
};

/**
 * Builds an HTTP-client double that records what the CLI asked the registry.
 *
 * The double returns the version list the harness configured, or rejects with
 * its configured error, so a test can assert both the request and the CLI's
 * failure handling without making a network call.
 *
 * @param state - The harness state holding the scripted reply.
 * @returns A `got`-shaped client for the CLI to call.
 */
const buildGotClient = (state: CliHarnessState) => ({
  get: (url: string, requestOptions: GotRequestOptions) => {
    state.requestedUrls.push(url);
    state.gotOptions.push(requestOptions);
    if (state.gotError) {
      return Promise.reject(state.gotError);
    }
    return Promise.resolve({body: {versions: state.gotVersions}});
  }
});

/** Builds the CLI API context with inert filesystem and registry doubles. */
const createCliHarness = (options: CliHarnessOptions = {}): CliHarness => {
  const state: CliHarnessState = {
    brokenLinkPaths: options.brokenLinkPaths ?? new Set(),
    configData: options.configData ?? {plugins: [], localPlugins: []},
    existingPaths: options.existingPaths ?? null,
    inaccessibleCode: options.inaccessibleCode ?? 'EACCES',
    inaccessiblePaths: options.inaccessiblePaths ?? new Set(),
    fsExistsSyncResult: options.fsExistsSyncResult ?? true,
    fsReadFileSyncCallCount: 0,
    fsReadFileSyncValue: options.fsReadFileSyncValue,
    gotError: options.gotError ?? null,
    gotOptions: [],
    gotVersions: 'gotVersions' in options ? options.gotVersions : {'1.0.0': {}},
    hasReadFileSyncOverride: options.hasReadFileSyncOverride ?? false,
    requestedUrls: [],
    savedConfigs: []
  };

  const api = createCliApi({
    env: {
      NODE_ENV: options.env?.NODE_ENV ?? 'test',
      XDG_CONFIG_HOME: options.env?.XDG_CONFIG_HOME,
      APPDATA: options.env?.APPDATA
    },
    fsModule: buildFsModule(state),
    readUserFile: (_target, kind) => {
      const text = readConfigContents(state);
      const bytes = Buffer.byteLength(text, 'utf8');
      const maxBytes = USER_FILE_MAX_BYTES[kind];
      return bytes > maxBytes ? {kind: 'too-large', observedBytes: maxBytes + 1} : {kind: 'text', text, bytes};
    },
    gotClient: buildGotClient(state),
    appData: options.appData,
    homeDirectory: options.homeDirectory,
    moduleDirectory: options.moduleDirectory ?? CLI_DIRECTORY,
    platform: options.platform,
    registryUrl: options.registryUrl ?? 'https://registry.npmjs.org/'
  });

  return {api, state};
};

const assertPluginListAndInstalled = (api: CliApi): void => {
  expect(api.list()).toBe('plugin-alpha\n@scope/plugin\nplugin');
  expect(api.isInstalled('plugin-alpha')).toBe(true);
  expect(api.isInstalled('@scope/plugin')).toBe(true);
  expect(api.isInstalled('plugin')).toBe(true);
  expect(api.isInstalled('local-alpha', true)).toBe(true);
  expect(api.isInstalled('@scope/local-plugin', true)).toBe(true);
  expect(api.isInstalled('local-plugin', true)).toBe(true);
};

test('list() and isInstalled() read configured plugin state', () => {
  const {api} = createCliHarness({
    configData: {
      plugins: ['plugin-alpha', '@scope/plugin@1.0.0', 'plugin#tag'],
      localPlugins: ['local-alpha', '@scope/local-plugin@2.0.0', 'local-plugin#tag']
    }
  });
  assertPluginListAndInstalled(api);
});

test('list() accepts JSON5 plugin config with comments and trailing commas', () => {
  const {api} = createCliHarness({
    fsReadFileSyncValue: `{
      // plugin sources
      plugins: ['plugin-alpha', '@scope/plugin@1.0.0', 'plugin#tag',],
      localPlugins: ['local-alpha', '@scope/local-plugin@2.0.0', 'local-plugin#tag',],
    }`,
    hasReadFileSyncOverride: true
  });
  assertPluginListAndInstalled(api);
});

test('install() persists plugin entries from npm checks', async () => {
  const {api, state} = createCliHarness();
  const controller = new AbortController();

  await api.install('plugin-alpha', {signal: controller.signal});

  expect(state.requestedUrls).toEqual(['https://registry.npmjs.org/plugin-alpha']);
  expect(state.gotOptions[0]).toMatchObject({
    signal: controller.signal,
    timeout: {request: 10_000}
  });
  expect(state.savedConfigs.at(-1)).toEqual({
    plugins: ['plugin-alpha'],
    localPlugins: []
  });
});

test('install() persists local plugin entries when local install is requested', async () => {
  const {api, state} = createCliHarness();

  await api.install('local-plugin', {locally: true});

  expect(state.requestedUrls).toEqual(['https://registry.npmjs.org/local-plugin']);
  expect(state.savedConfigs.at(-1)).toEqual({
    plugins: [],
    localPlugins: ['local-plugin']
  });
});

test('install() rejects duplicate local plugins that already exist in config', async () => {
  const {api} = createCliHarness({
    configData: {plugins: [], localPlugins: ['local-plugin']}
  });

  await expect(api.install('local-plugin', {locally: true})).rejects.toBe('local-plugin is already installed');
});

test('install() maps npm and transport errors to stable user-facing messages', async () => {
  const missingPluginHarness = createCliHarness({
    gotError: {statusCode: 404, message: 'Not found'}
  });
  await expect(missingPluginHarness.api.install('missing-plugin')).rejects.toBe('missing-plugin not found on npm');

  const unstablePluginHarness = createCliHarness({
    gotError: {message: 'socket hang up'}
  });
  await expect(unstablePluginHarness.api.install('unstable-plugin')).rejects.toBe(
    'socket hang up\nPlugin check failed. Check your internet connection or retry later.'
  );
});

test('public plugin methods validate runtime plugin inputs', async () => {
  const {api} = createCliHarness();

  await expect(api.existsOnNpm('   ')).rejects.toThrow('Plugin specifier cannot be empty');
  await expect(api.install('   ')).rejects.toThrow('Plugin specifier cannot be empty');
  expect(() => api.isInstalled('   ')).toThrow('Plugin specifier cannot be empty');
  await expect(api.uninstall('   ')).rejects.toThrow('Plugin specifier cannot be empty');
});

test('install() validates runtime option inputs', async () => {
  const {api} = createCliHarness();

  // SAFETY: These values deliberately violate the static option contract to test runtime validation.
  await expect(api.install('plugin-alpha', {locally: 'yes' as never})).rejects.toThrow();
  // SAFETY: This value deliberately violates the AbortSignal contract to test runtime validation.
  await expect(api.install('plugin-alpha', {signal: 'not-a-signal' as never})).rejects.toThrow();
});

test('install() rejects malformed persisted plugin arrays before saving', async () => {
  const {api, state} = createCliHarness({
    configData: {plugins: {bad: true}, localPlugins: []}
  });

  await expect(api.install('plugin-alpha')).rejects.toThrow();
  expect(state.savedConfigs).toEqual([]);
});

test('uninstall() rejects malformed persisted plugin arrays before saving', async () => {
  const {api, state} = createCliHarness({
    configData: {plugins: [], localPlugins: {bad: true}}
  });

  await expect(api.uninstall('plugin-alpha')).rejects.toThrow();
  expect(state.savedConfigs).toEqual([]);
});

test('existsOnNpm() rejects malformed responses that do not include versions', async () => {
  const {api} = createCliHarness({gotVersions: undefined});

  await expect(api.existsOnNpm('plugin-without-versions')).rejects.toMatchObject({
    body: {versions: undefined}
  });
});

test('existsOnNpm() joins registry URLs with path segments safely', async () => {
  const {api, state} = createCliHarness({
    registryUrl: 'https://registry.npmjs.org/custom/segment'
  });

  await api.existsOnNpm('plugin-alpha');

  expect(state.requestedUrls).toEqual(['https://registry.npmjs.org/custom/segment/plugin-alpha']);
});

test('uninstall() removes installed plugins and rejects unknown plugins', async () => {
  const installedPluginHarness = createCliHarness({
    configData: {plugins: ['plugin-a', 'plugin-b'], localPlugins: []}
  });

  await installedPluginHarness.api.uninstall('plugin-a');
  expect(installedPluginHarness.state.savedConfigs.at(-1)).toEqual({
    plugins: ['plugin-b'],
    localPlugins: []
  });

  const unknownPluginHarness = createCliHarness({
    configData: {plugins: ['plugin-a', 'plugin-b'], localPlugins: []}
  });
  await expect(unknownPluginHarness.api.uninstall('plugin-z')).rejects.toThrow('plugin-z is not installed');
});

test('uninstall() removes locally installed plugins', async () => {
  const installedPluginHarness = createCliHarness({
    configData: {plugins: ['plugin-a'], localPlugins: ['plugin-local']}
  });

  await installedPluginHarness.api.uninstall('plugin-local');

  expect(installedPluginHarness.state.savedConfigs.at(-1)).toEqual({
    plugins: ['plugin-a'],
    localPlugins: []
  });
});

test('exists(), list(), and isInstalled() handle empty or malformed plugin arrays', () => {
  const normalHarness = createCliHarness();
  expect(normalHarness.api.exists()).toBe(true);
  expect(normalHarness.api.list()).toBe(false);

  const malformedHarness = createCliHarness({
    configData: {
      plugins: {not: 'an-array'},
      localPlugins: []
    }
  });
  expect(malformedHarness.api.isInstalled('plugin-x')).toBe(false);
});

test('plugin commands refuse an oversized config without writing', async () => {
  const oversized = JSON.stringify({plugins: [], localPlugins: []}) + ' '.repeat(USER_FILE_MAX_BYTES.config);
  const {api, state} = createCliHarness({hasReadFileSyncOverride: true, fsReadFileSyncValue: oversized});

  expect(() => api.list()).toThrow('source byte limit');
  await expect(api.install('plugin-alpha')).rejects.toThrow('source byte limit');
  expect(state.savedConfigs).toHaveLength(0);
});

test('exists() returns false when config file is missing without reading config contents', () => {
  const {api, state} = createCliHarness({fsExistsSyncResult: false});

  expect(api.exists()).toBe(false);
  expect(state.fsReadFileSyncCallCount).toBe(0);
});

test.each([
  {label: 'prefers config.json5 in production', filename: 'config.json5'},
  {label: 'falls back to legacy hyper.json when config.json5 is absent', filename: 'hyper.json'}
])('configPath $label', ({filename}) => {
  const expectedPath = path.join('/tmp/velocetty-xdg', 'Hyper', filename);
  const {api} = createCliHarness({
    env: {
      NODE_ENV: 'production',
      XDG_CONFIG_HOME: '/tmp/velocetty-xdg'
    },
    existingPaths: new Set([expectedPath])
  });

  expect(api.configPath).toBe(expectedPath);
  expect(api.exists()).toBe(true);
});

test.each([
  {label: 'prefers dev config.json5 when present', filename: 'config.json5'},
  {label: 'falls back to dev legacy hyper.json when config.json5 is absent', filename: 'hyper.json'}
])('configPath $label outside production uses the module-relative development file', ({filename}) => {
  const moduleDirectory = '/tmp/velocetty-module/cli';
  const expectedPath = path.join(moduleDirectory, '..', filename);
  const {api} = createCliHarness({
    env: {
      NODE_ENV: 'development'
    },
    existingPaths: new Set([expectedPath]),
    moduleDirectory
  });

  expect(api.configPath).toBe(expectedPath);
  expect(api.exists()).toBe(true);
});

test('configPath uses APPDATA for Windows production resolution when provided', () => {
  const appData = String.raw`C:\Users\alice\AppData\Roaming`;
  const expectedPath = path.win32.join(appData, 'Hyper', 'config.json5');
  const {api} = createCliHarness({
    appData,
    env: {
      NODE_ENV: 'production'
    },
    existingPaths: new Set([expectedPath]),
    homeDirectory: 'C:\\Users\\alice',
    platform: 'win32'
  });

  expect(api.configPath).toBe(expectedPath);
  expect(api.exists()).toBe(true);
});

test.each([
  {
    label: 'falls back to the home-directory APPDATA path on Windows',
    appData: undefined,
    filename: 'hyper.json',
    homeDirectory: 'C:\\Users\\bob'
  },
  {
    label: 'treats blank APPDATA as unset on Windows',
    appData: '   ',
    filename: 'config.json5',
    homeDirectory: 'C:\\Users\\carol'
  }
])('configPath $label', ({appData, filename, homeDirectory}) => {
  const inferredAppData = path.win32.join(homeDirectory, 'AppData', 'Roaming');
  const expectedPath = path.win32.join(inferredAppData, 'Hyper', filename);
  const {api} = createCliHarness({
    appData,
    env: {NODE_ENV: 'production'},
    existingPaths: new Set([expectedPath]),
    homeDirectory,
    platform: 'win32'
  });

  expect(api.configPath).toBe(expectedPath);
  expect(api.exists()).toBe(true);
});

test('configPath creates in the Velocetty tree when nothing exists', () => {
  const expectedPath = path.join('/tmp/velocetty-xdg', 'Velocetty', 'config.json5');
  const {api} = createCliHarness({
    env: {NODE_ENV: 'production', XDG_CONFIG_HOME: '/tmp/velocetty-xdg'},
    existingPaths: new Set()
  });

  expect(api.configPath).toBe(expectedPath);
  expect(api.exists()).toBe(false);
});

test('configPath prefers the Velocetty tree when both trees hold a config', () => {
  const velocettyPath = path.join('/tmp/velocetty-xdg', 'Velocetty', 'config.json5');
  const hyperPath = path.join('/tmp/velocetty-xdg', 'Hyper', 'config.json5');
  const {api} = createCliHarness({
    env: {NODE_ENV: 'production', XDG_CONFIG_HOME: '/tmp/velocetty-xdg'},
    existingPaths: new Set([velocettyPath, hyperPath])
  });

  expect(api.configPath).toBe(velocettyPath);
  expect(api.exists()).toBe(true);
});

test('configPath keeps a dangling Velocetty link ahead of a readable Hyper config', () => {
  const velocettyPath = path.join('/tmp/velocetty-xdg', 'Velocetty', 'config.json5');
  const hyperPath = path.join('/tmp/velocetty-xdg', 'Hyper', 'config.json5');
  const {api} = createCliHarness({
    brokenLinkPaths: new Set([velocettyPath]),
    env: {NODE_ENV: 'production', XDG_CONFIG_HOME: '/tmp/velocetty-xdg'},
    existingPaths: new Set([hyperPath])
  });

  // The Velocetty file is dotfiles-managed and only its target is missing.
  // Falling through to Hyper would have the CLI write a file the application
  // ignores, so the dangling link must still win.
  expect(api.configPath).toBe(velocettyPath);
});

test('configPath reports an inaccessible Velocetty config instead of falling through to Hyper', () => {
  const velocettyPath = path.join('/tmp/velocetty-xdg', 'Velocetty', 'config.json5');
  const hyperPath = path.join('/tmp/velocetty-xdg', 'Hyper', 'config.json5');
  const {api} = createCliHarness({
    env: {NODE_ENV: 'production', XDG_CONFIG_HOME: '/tmp/velocetty-xdg'},
    existingPaths: new Set([hyperPath]),
    inaccessiblePaths: new Set([velocettyPath])
  });

  // A permission fault means the file may exist. Reporting the Hyper copy
  // instead would read a different configuration than the application does.
  expect(api.configPath).toBe(velocettyPath);
  expect(api.configInspection).toBe('inaccessible');
});

test('a config path whose inspection fails for another reason is inaccessible, not absent', () => {
  const velocettyPath = path.join('/tmp/velocetty-xdg', 'Velocetty', 'config.json5');
  const {api} = createCliHarness({
    env: {NODE_ENV: 'production', XDG_CONFIG_HOME: '/tmp/velocetty-xdg'},
    existingPaths: new Set(),
    inaccessibleCode: 'ELOOP',
    inaccessiblePaths: new Set([velocettyPath])
  });

  // Only `ENOENT` and `ENOTDIR` establish absence, so a symlink loop leaves
  // presence unresolved: the CLI reports the path it could not inspect rather
  // than falling through to a copy the application would not read.
  expect(api.configPath).toBe(velocettyPath);
  expect(api.configInspection).toBe('inaccessible');
});

test('an inaccessible config read names accessibility rather than absence', () => {
  const velocettyPath = path.join('/tmp/velocetty-xdg', 'Velocetty', 'config.json5');
  const {api} = createCliHarness({
    env: {NODE_ENV: 'production', XDG_CONFIG_HOME: '/tmp/velocetty-xdg'},
    inaccessiblePaths: new Set([velocettyPath])
  });

  expect(() => api.list()).toThrow(
    `Config file could not be inspected because it is not accessible: ${velocettyPath}.`
  );
});

test('configPath ignores a relative XDG_CONFIG_HOME on Linux', () => {
  const homeDirectory = '/home/dana';
  const {api} = createCliHarness({
    env: {NODE_ENV: 'production', XDG_CONFIG_HOME: 'relative'},
    existingPaths: new Set(),
    homeDirectory,
    platform: 'linux'
  });

  expect(api.configPath).toBe(path.posix.join(homeDirectory, '.config', 'Velocetty', 'config.json5'));
});

test.each([
  {label: 'when APPDATA is unset', appData: undefined, homeDirectory: 'C:\\Users\\erin'},
  {label: 'when APPDATA is blank', appData: '   ', homeDirectory: 'C:\\Users\\frank'}
])('configPath creates under the home-directory APPDATA path $label', ({appData, homeDirectory}) => {
  const expectedPath = path.win32.join(homeDirectory, 'AppData', 'Roaming', 'Velocetty', 'config.json5');
  const {api} = createCliHarness({
    appData,
    env: {NODE_ENV: 'production'},
    existingPaths: new Set(),
    homeDirectory,
    platform: 'win32'
  });

  expect(api.configPath).toBe(expectedPath);
});

test('the not-found path names the Velocetty creation path', () => {
  const cliIndexSource = readFileSync(path.join(CLI_DIRECTORY, 'index.ts'), 'utf8');
  const expectedPath = path.join('/tmp/velocetty-xdg', 'Velocetty', 'config.json5');
  const {api} = createCliHarness({
    env: {NODE_ENV: 'production', XDG_CONFIG_HOME: '/tmp/velocetty-xdg'},
    existingPaths: new Set()
  });

  // `checkConfig` interpolates `api.configPath`, so the message the user sees
  // is only correct while the resolver's creation path stays in Velocetty.
  expect(cliIndexSource).toMatch(/Config file not found: \$\{api\.configPath\}/);
  expect(api.exists()).toBe(false);
  expect(api.configPath).toBe(expectedPath);
});

test('createCliApi() keeps request and config state isolated per instance', async () => {
  const leftHarness = createCliHarness();
  const rightHarness = createCliHarness({
    configData: {plugins: ['plugin-beta'], localPlugins: ['local-beta']}
  });

  await Promise.all([leftHarness.api.install('plugin-alpha'), rightHarness.api.install('plugin-gamma')]);

  expect(leftHarness.state.requestedUrls).toEqual(['https://registry.npmjs.org/plugin-alpha']);
  expect(rightHarness.state.requestedUrls).toEqual(['https://registry.npmjs.org/plugin-gamma']);
  expect(leftHarness.state.savedConfigs.at(-1)).toEqual({
    plugins: ['plugin-alpha'],
    localPlugins: []
  });
  expect(rightHarness.state.savedConfigs.at(-1)).toEqual({
    plugins: ['plugin-beta', 'plugin-gamma'],
    localPlugins: ['local-beta']
  });
});

test('a CLI install refuses a serialized edit beyond the config ceiling', async () => {
  const template = JSON.stringify({config: {padding: ''}, plugins: [], localPlugins: []});
  const source = template.replace('""', '"' + 'x'.repeat(USER_FILE_MAX_BYTES.config - template.length) + '"');
  const {api, state} = createCliHarness({hasReadFileSyncOverride: true, fsReadFileSyncValue: source});
  expect(Buffer.byteLength(source)).toBe(USER_FILE_MAX_BYTES.config);
  await expect(api.install('plugin-alpha')).rejects.toThrow('would exceed the 1 MiB config source byte limit');
  expect(state.savedConfigs).toEqual([]);
});
