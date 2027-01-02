/**
 * @file CLI helpers for reading, validating, and mutating Hyper plugin config.
 *
 * Invariants:
 * - `parseJson5StrictWithSchema` must reject malformed JSON5 or schema-invalid
 *   input so CLI operations only run against validated config.
 * - `stringifyJson5` must emit deterministic, stable output so config
 *   round-trips preserve formatting expectations.
 *
 * Cross-links:
 * - Shared JSON5 helper implementation:
 *   `shared/src/config/json5-config.ts` (`parseJson5StrictWithSchema`,
 *   `stringifyJson5`).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

import got from 'got';
import registryUrlModule from 'registry-url';
import {z} from 'zod';
import {isNumber, isObject, isString} from '@shared/types/guards';
import type {JsonValue} from '@shared/types/json';
import {parseJson5StrictWithSchema, stringifyJson5} from '@shared/config/json5-config';
import {admitSourceBytes} from '@shared/config/bounded-file-policy';
import {readBoundedUtf8, utf8ByteCount, type ReadUserFile} from '../app/config/bounded-utf8-reader';
import {
  type ConfigInspection,
  type ConfigLocations,
  createPathProbe,
  resolveConfigLocations
} from '@shared/config/config-tree';

/** Branded type for plugin specifiers (e.g., 'hyper-plugin', '@scope/plugin@1.0.0') */
type PluginSpecifier = string & {readonly __brand: 'PluginSpecifier'};

/** Branded type for normalized npm package names (e.g., 'hyper-plugin', '@scope%2fplugin') */
type PackageName = string & {readonly __brand: 'PackageName'};

/**
 * The slice of the filesystem this module depends on.
 *
 * Written out rather than derived with `Pick<typeof fs, …>`: the picked
 * overloads are the full Node ones, which couple `readFileSync`'s return type
 * to the encoding argument. A test double that always answers text cannot
 * satisfy that, and the narrowing keeps the two in step.
 */
type CliApiFsModule = {
  existsSync(target: string): boolean;
  lstatSync(target: string): CliApiPathEntry;
  statSync(target: string): CliApiPathEntry;
  writeFileSync(target: string, contents: string, encoding: 'utf8'): void;
};

/**
 * What a successful `stat` or `lstat` proves to the probe.
 *
 * The probe distinguishes throw from no-throw and reads nothing else, so the
 * slice names that single fact rather than exposing Node's `Stats`, which a
 * double would have to reproduce field by field.
 */
type CliApiPathEntry = object;

/**
 * The slice of the HTTP client this module depends on.
 *
 * `Pick<typeof got, 'get'>` drags in got's whole generic overload set, whose
 * `url` parameter is `string | URL` and whose options type is far wider than
 * the fields sent below. Naming the surface keeps a focused double admissible
 * without loosening the call.
 *
 * The body stays `unknown`: the only caller hands it to a Zod schema, so a
 * generic type argument would add a claim the client cannot verify.
 */
type CliApiGotClient = {
  get(
    url: string,
    options: {
      readonly timeout: {readonly request: number};
      readonly responseType: 'json';
      readonly signal: AbortSignal | undefined;
    }
  ): Promise<{body: unknown}>;
};

type CliApiEnvironment = {
  readonly APPDATA?: string;
  readonly NODE_ENV?: string;
  readonly XDG_CONFIG_HOME?: string;
};

type CliApiOptions = {
  readonly appData?: string;
  readonly env?: CliApiEnvironment;
  readonly fsModule?: CliApiFsModule;
  readonly readUserFile?: ReadUserFile;
  readonly gotClient?: CliApiGotClient;
  readonly homeDirectory?: string;
  readonly moduleDirectory?: string;
  readonly platform?: NodeJS.Platform;
  readonly registryUrl?: string;
};

type CliApiDependencies = {
  readonly env: CliApiEnvironment;
  readonly fsModule: CliApiFsModule;
  readonly gotClient: CliApiGotClient;
  readonly platform: NodeJS.Platform;
  readonly registryUrl: string;
};

type CliRuntimeConfig = {
  readonly appData: string | undefined;
  readonly homeDirectory: string;
  readonly moduleDirectory: string;
  readonly configPath: string;
  /** Whether the resolved config path could be inspected at all. */
  readonly configInspection: ConfigInspection;
};

type CliApiContext = CliApiDependencies & CliRuntimeConfig;

const npmRegistryResponseSchema = z.object({
  name: z.string().optional(),
  versions: z.record(z.string(), z.json())
});

type NpmRegistryResponse = z.infer<typeof npmRegistryResponseSchema>;

type ConfigPathInput = {
  readonly appData: string | undefined;
  readonly env: Pick<CliApiEnvironment, 'NODE_ENV' | 'XDG_CONFIG_HOME'>;
  readonly fsModule: CliApiFsModule;
  readonly homeDirectory: string;
  readonly moduleDirectory: string;
  readonly platform: NodeJS.Platform;
};

/**
 * Public CLI helper surface for inspecting and mutating Hyper plugin config.
 */
export type CliApi = {
  readonly configPath: string;
  /**
   * Whether the resolved config path could be inspected.
   *
   * `inaccessible` means an error that does not establish absence, such as a
   * permission or I/O fault: the file may exist, so the CLI reports that it
   * cannot be read rather than that it is missing.
   */
  readonly configInspection: ConfigInspection;
  /** Returns `true` when the resolved config file exists on disk. */
  exists: () => boolean;
  /**
   * Checks whether a plugin exists on npm.
   *
   * @param plugin Plugin specifier string validated at runtime.
   * @param signal Optional `AbortSignal` used to cancel the registry request.
   * @returns A promise that resolves with the schema-validated registry body.
   */
  existsOnNpm: (plugin: string, signal?: AbortSignal) => Promise<NpmRegistryResponse>;
  /**
   * Installs a plugin entry into the persisted config.
   *
   * @param plugin Plugin specifier string validated at runtime.
   * @param options Optional install controls such as local install mode or request cancellation.
   * @returns A promise that resolves after persisting the updated config.
   */
  install: (plugin: string, options?: InstallOptions) => Promise<void>;
  /**
   * Reports whether a plugin is already configured.
   *
   * @param plugin Plugin specifier string validated at runtime.
   * @param locally When `true`, checks `localPlugins` instead of `plugins`.
   * @returns `true` when the plugin is present in the selected config list.
   */
  isInstalled: (plugin: string, locally?: boolean) => boolean;
  /** Returns newline-delimited configured plugins or `false` when the list is empty. */
  list: () => string | false;
  /**
   * Removes a plugin entry from the persisted config.
   *
   * @param plugin Plugin specifier string validated at runtime.
   * @returns A promise that resolves after persisting the updated config.
   */
  uninstall: (plugin: string) => Promise<void>;
};

/** Smart constructor for PluginSpecifier with runtime validation */
const pluginSpecifier = (value: string): PluginSpecifier => {
  const trimmedValue = value.trim();
  if (!trimmedValue) {
    throw new Error('Plugin specifier cannot be empty');
  }
  // SAFETY: This constructor is reached only after the empty-input check above.
  return trimmedValue as PluginSpecifier;
};

/** Smart constructor for PackageName (output of normalization) */
const packageName = (value: string): PackageName => {
  // SAFETY: getPackageName derives this value from a validated plugin specifier.
  return value as PackageName;
};

const currentModuleDirectory = path.dirname(fileURLToPath(import.meta.url));

/**
 * Selects the path dialect that matches the target platform.
 *
 * The CLI resolves configuration paths for the platform it is acting on,
 * which a test can vary independently of the host, so the choice is made from
 * the injected platform rather than from `process.platform`.
 *
 * @param platform - The platform whose paths are being resolved.
 * @returns `path.win32` for Windows, otherwise `path.posix`.
 */
const getPlatformPath = (platform: NodeJS.Platform) => (platform === 'win32' ? path.win32 : path.posix);

const resolveDependencies = (options: CliApiOptions = {}): CliApiDependencies => ({
  env: options.env ?? {
    APPDATA: process.env.APPDATA,
    NODE_ENV: process.env.NODE_ENV,
    XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME
  },
  fsModule: options.fsModule ?? fs,
  gotClient: options.gotClient ?? got,
  platform: options.platform ?? process.platform,
  registryUrl: options.registryUrl ?? registryUrlModule()
});

const resolveRuntimeConfig = (dependencies: CliApiDependencies, options: CliApiOptions = {}): CliRuntimeConfig => {
  const homeDirectory = options.homeDirectory ?? os.homedir();
  const appData = options.appData ?? dependencies.env.APPDATA;
  const moduleDirectory = options.moduleDirectory ?? currentModuleDirectory;

  const resolvedConfig = resolveConfigPath({
    appData,
    env: dependencies.env,
    fsModule: dependencies.fsModule,
    homeDirectory,
    moduleDirectory,
    platform: dependencies.platform
  });

  return {
    appData,
    configInspection: resolvedConfig.inspection,
    configPath: resolvedConfig.path,
    homeDirectory,
    moduleDirectory
  };
};

const resolveCliApiContext = (options: CliApiOptions = {}): CliApiContext => {
  const dependencies = resolveDependencies(options);
  const runtimeConfig = resolveRuntimeConfig(dependencies, options);

  return {
    ...dependencies,
    ...runtimeConfig
  };
};

/**
 * Normalizes the configured application-data directory.
 *
 * A missing, empty, or whitespace-only value means "use the platform
 * default", so it is treated as absent rather than passed through as a
 * directory name that cannot exist.
 *
 * @param appData - The value read from the configuration, if any.
 * @returns The configured path, or `undefined` when it is unusable.
 */
const normalizeConfiguredAppData = (appData: string | undefined): string | undefined => {
  if (!isString(appData)) {
    return undefined;
  }

  return appData.trim() ? appData : undefined;
};

/**
 * Resolves the CLI's active `config.json5` with the shared resolver.
 *
 * The CLI is on the `@shared` side of the package boundary, so it cannot import
 * the app copy. KB-PATH-2 keeps the two resolvers identical. Its relation to
 * the main process's inputs differs only in what it can observe:
 *
 * - the development flag is `NODE_ENV !== 'production'`;
 * - the development directory is the repository root relative to this module;
 * - `APPDATA` stands in for Electron's `appData`, with a home-based default;
 * - `sameFile` compares joined paths, because this slice cannot call `realpath`.
 *
 * The probe still distinguishes a dangling symlink from an absent file, so a
 * dotfiles-managed configuration the CLI cannot follow is not mistaken for a
 * missing one and shadowed by a file the application would ignore. It also
 * reports a permission or I/O fault, which reaches the caller as
 * `inspection: 'inaccessible'` so the CLI can say why it cannot read the file
 * instead of claiming it does not exist.
 *
 * These differences are recorded in `docs/tracking-issues.md`.
 */
const resolveConfigPath = ({
  appData,
  env,
  fsModule,
  homeDirectory,
  moduleDirectory,
  platform
}: ConfigPathInput): ConfigLocations['config'] => {
  const platformPath = getPlatformPath(platform);
  const appDataDirectory =
    normalizeConfiguredAppData(appData) ?? platformPath.join(homeDirectory, 'AppData', 'Roaming');

  const locations = resolveConfigLocations({
    platform,
    xdgConfigHome: env.XDG_CONFIG_HOME,
    homeDirectory,
    appDataDirectory,
    hyperUserDataDirectory: platformPath.join(appDataDirectory, 'Hyper'),
    development: {
      enabled: env.NODE_ENV !== 'production',
      directory: platformPath.join(moduleDirectory, '..')
    },
    // The shared probe, not a local copy: the application and the CLI must
    // classify a dangling symlink, a permission fault, and an absent file the
    // same way, or KB-PATH-2's parity would stop meaning what it claims.
    probe: createPathProbe(fsModule),
    // The CLI's narrow filesystem slice cannot call `realpath`, so identical
    // joined paths are the strongest equality it can establish.
    sameFile: (left, right) => left === right
  });

  return locations.config;
};

const pluginNameSchema = z.string().refine((value) => value.trim().length > 0, {
  message: 'Plugin identifiers must not be empty or whitespace-only.'
});

const cliConfigReadSchema = z
  .object({
    plugins: z.preprocess((value) => (Array.isArray(value) ? value : []), z.array(pluginNameSchema)).default([]),
    localPlugins: z.preprocess((value) => (Array.isArray(value) ? value : []), z.array(pluginNameSchema)).default([])
  })
  .catchall(z.json());

const cliConfigSchema = z
  .object({
    plugins: z.array(pluginNameSchema).default([]),
    localPlugins: z.array(pluginNameSchema).default([])
  })
  .catchall(z.json());

type ParsedCliConfig = z.infer<typeof cliConfigReadSchema>;

type NormalizedCliConfig = Omit<ParsedCliConfig, 'plugins' | 'localPlugins'> & {
  plugins: PluginSpecifier[];
  localPlugins: PluginSpecifier[];
};

/**
 * Derives the npm package name from a plugin specifier.
 *
 * A specifier may name a version with `@` and a git ref with `#`; neither
 * belongs in the package name the registry is asked about. A scoped name
 * keeps its leading `@` and encodes the separating slash, which is the form
 * the registry API expects for a scoped package.
 *
 * @param plugin - A validated plugin specifier.
 * @returns The registry package name.
 *
 * @example
 * ```ts
 * getPackageName(pluginSpecifier('hyper-solarized#v1.2.0')); // 'hyper-solarized'
 * ```
 */
function getPackageName(plugin: PluginSpecifier): PackageName {
  const isScoped = plugin[0] === '@';
  const nameWithoutVersion = plugin.split('#')[0];

  if (isScoped) {
    return packageName(`@${nameWithoutVersion.split('@')[1].replace('/', '%2f')}`);
  }

  return packageName(nameWithoutVersion.split('@')[0]);
}

const getBasePluginSpecifier = (plugin: PluginSpecifier): PluginSpecifier => {
  const nameWithoutTag = plugin.split('#')[0];
  if (!nameWithoutTag) {
    throw new Error('Plugin specifier cannot be empty');
  }

  if (nameWithoutTag.startsWith('@')) {
    const versionSeparatorIndex = nameWithoutTag.indexOf('@', nameWithoutTag.indexOf('/') + 1);
    return pluginSpecifier(
      versionSeparatorIndex === -1 ? nameWithoutTag : nameWithoutTag.slice(0, versionSeparatorIndex)
    );
  }

  const versionSeparatorIndex = nameWithoutTag.indexOf('@');
  return pluginSpecifier(
    versionSeparatorIndex === -1 ? nameWithoutTag : nameWithoutTag.slice(0, versionSeparatorIndex)
  );
};

const hasStatusCode = (value: unknown): value is {statusCode: number} =>
  isObject(value) && 'statusCode' in value && isNumber(value.statusCode);

/** Narrows a value to an object carrying a string `message` field. */
const hasMessage = (value: unknown): value is {message: string} =>
  isObject(value) && 'message' in value && isString(value.message);

const getErrorMessage = (value: unknown): string => {
  if (value instanceof Error) {
    return value.message;
  }
  if (hasMessage(value)) {
    return value.message;
  }
  return String(value);
};

const handleNpmCheckError = (err: unknown, plugin: PluginSpecifier): Promise<never> => {
  const statusCode = hasStatusCode(err) ? err.statusCode : undefined;
  if (statusCode === 404) {
    return Promise.reject(`${plugin} not found on npm`);
  }
  if (statusCode === 200) {
    return Promise.reject(`Malformed npm registry response for ${plugin}`);
  }

  const errorMessage = getErrorMessage(err);
  return Promise.reject(`${errorMessage}\nPlugin check failed. Check your internet connection or retry later.`);
};

const resolveRegistryPackageUrl = (registryUrl: string, packageNameValue: PackageName): string => {
  const normalizedBase = new URL(registryUrl);
  if (!normalizedBase.pathname.endsWith('/')) {
    normalizedBase.pathname = `${normalizedBase.pathname}/`;
  }

  return new URL(packageNameValue.toLowerCase(), normalizedBase).toString();
};

type InstallOptions = {
  readonly locally?: boolean;
  readonly signal?: AbortSignal;
};

const installOptionsSchema = z
  .object({
    locally: z.boolean().optional(),
    signal: z.instanceof(AbortSignal).optional()
  })
  .strict();

const validatePluginInput = (value: unknown): PluginSpecifier => pluginSpecifier(z.string().parse(value));

const validateOptionalSignalInput = (value: unknown): AbortSignal | undefined =>
  value === undefined ? undefined : z.instanceof(AbortSignal).parse(value);

const validateOptionalBooleanInput = (value: unknown): boolean | undefined => z.boolean().optional().parse(value);

/**
 * Creates a CLI API instance bound to the provided filesystem, environment, and registry dependencies.
 *
 * @param options Optional dependency overrides for filesystem, environment, platform, and npm registry access.
 * @returns A `CliApi` instance that reads and writes the resolved Hyper config path.
 */
export const createCliApi = (options: CliApiOptions = {}): CliApi => {
  const context = resolveCliApiContext(options);
  const {configPath} = context;

  /**
   * Reads the active config.
   *
   * An unreadable path is refused here rather than left to `readFileSync`: the
   * raw `EACCES` names the operation but not the configuration the user meant,
   * and a caller that saw only "file not found" would send them looking for a
   * file that may well be there.
   */
  const getFileContents = () => {
    if (context.configInspection === 'inaccessible') {
      throw new Error(
        `Config file could not be inspected because it is not accessible: ${configPath}. ` +
          'Check that the file and its directory are readable, then retry.'
      );
    }
    const read = (options.readUserFile ?? readBoundedUtf8)(configPath, 'config');
    if (read.kind === 'too-large') {
      throw new Error('Config file exceeds the 1 MiB source byte limit. Reduce its size and retry.');
    }
    return read.text;
  };

  const normalizeParsedConfig = (config: ParsedCliConfig): NormalizedCliConfig => {
    return {
      ...config,
      plugins: config.plugins.map((entry) => pluginSpecifier(entry)),
      localPlugins: config.localPlugins.map((entry) => pluginSpecifier(entry))
    };
  };

  const getParsedFile = (): NormalizedCliConfig =>
    normalizeParsedConfig(parseJson5StrictWithSchema(getFileContents(), cliConfigReadSchema));

  const getValidatedMutableFile = (): NormalizedCliConfig =>
    normalizeParsedConfig(parseJson5StrictWithSchema(getFileContents(), cliConfigSchema));

  const getPluginsByKey = (key: 'plugins' | 'localPlugins'): PluginSpecifier[] =>
    getParsedFile()[key].map((plugin) => getBasePluginSpecifier(plugin));

  const getPlugins = () => getPluginsByKey('plugins');
  const getLocalPlugins = () => getPluginsByKey('localPlugins');

  const exists = () => context.fsModule.existsSync(configPath);

  const isInstalled = (plugin: string, locally?: boolean) => {
    const validatedPlugin = getBasePluginSpecifier(validatePluginInput(plugin));
    const validatedLocally = validateOptionalBooleanInput(locally);
    const installedPlugins = validatedLocally ? getLocalPlugins() : getPlugins();
    return installedPlugins.includes(validatedPlugin);
  };

  const save = (config: JsonValue) => {
    const text = stringifyJson5(config);
    if (admitSourceBytes(utf8ByteCount(text), 'config') === 'too-large') {
      throw new Error('Plugin edit would exceed the 1 MiB config source byte limit.');
    }
    return context.fsModule.writeFileSync(configPath, text, 'utf8');
  };

  const existsOnNpm = (plugin: string, signal?: AbortSignal) => {
    return Promise.resolve().then(() => {
      const validatedPlugin = validatePluginInput(plugin);
      const validatedSignal = validateOptionalSignalInput(signal);
      const requestUrl = resolveRegistryPackageUrl(context.registryUrl, getPackageName(validatedPlugin));
      return context.gotClient
        .get(requestUrl, {
          timeout: {request: 10_000},
          responseType: 'json',
          signal: validatedSignal
        })
        .then((res) => {
          const validated = npmRegistryResponseSchema.safeParse(res.body);
          if (!validated.success) {
            throw res;
          }
          return validated.data;
        });
    });
  };

  const install = (plugin: string, options: InstallOptions = {}) => {
    return Promise.resolve()
      .then(() => {
        const validatedPlugin = getBasePluginSpecifier(validatePluginInput(plugin));
        const {locally = false, signal} = installOptionsSchema.parse(options);
        return {locally, signal, validatedPlugin};
      })
      .then(({locally, signal, validatedPlugin}) =>
        existsOnNpm(validatedPlugin, signal)
          .catch((error: unknown) => handleNpmCheckError(error, validatedPlugin))
          .then(() => {
            const config = getValidatedMutableFile();
            const pluginKey = locally ? 'localPlugins' : 'plugins';
            const installedPlugins = config[pluginKey].map((installedPlugin) =>
              getBasePluginSpecifier(installedPlugin)
            );
            if (installedPlugins.includes(validatedPlugin)) {
              throw `${validatedPlugin} is already installed`;
            }

            config[pluginKey] = [...config[pluginKey], validatedPlugin];
            save(config);
          })
      );
  };

  const uninstall = async (plugin: string) => {
    const validatedPlugin = getBasePluginSpecifier(validatePluginInput(plugin));
    const config = getValidatedMutableFile();
    const hasPlugin = config.plugins.some(
      (installedPlugin) => getBasePluginSpecifier(installedPlugin) === validatedPlugin
    );
    const hasLocalPlugin = config.localPlugins.some(
      (installedPlugin) => getBasePluginSpecifier(installedPlugin) === validatedPlugin
    );

    if (!hasPlugin && !hasLocalPlugin) {
      throw new Error(`${validatedPlugin} is not installed`);
    }

    config.plugins = config.plugins.filter(
      (installedPlugin) => getBasePluginSpecifier(installedPlugin) !== validatedPlugin
    );
    config.localPlugins = config.localPlugins.filter(
      (installedPlugin) => getBasePluginSpecifier(installedPlugin) !== validatedPlugin
    );
    save(config);
  };

  /**
   * Formats the installed plugins one per line.
   *
   * @returns The plugin names, or `false` when none are installed, so the
   * command reports its empty case rather than printing a blank line.
   */
  const list = () => {
    const plugins = getPlugins();
    if (plugins.length > 0) {
      return plugins.join('\n');
    }
    return false;
  };

  return {
    configInspection: context.configInspection,
    configPath,
    exists,
    existsOnNpm,
    install,
    isInstalled,
    list,
    uninstall
  };
};

const defaultCliApi = createCliApi();

/** Resolved Hyper config path for the default CLI API instance. */
export const configPath = defaultCliApi.configPath;

/** Whether the default CLI config path could be inspected. */
export const configInspection = defaultCliApi.configInspection;

/** Returns `true` when the default CLI config file exists on disk. */
export const exists = defaultCliApi.exists;

/**
 * Checks whether a plugin exists on npm for the default CLI API instance.
 *
 * @param plugin Plugin specifier string validated at runtime.
 * @param signal Optional `AbortSignal` used to cancel the registry request.
 * @returns A promise that resolves with the raw registry response body wrapper.
 */
export const existsOnNpm = defaultCliApi.existsOnNpm;

/**
 * Installs a plugin entry into the persisted config for the default CLI API instance.
 *
 * @param plugin Plugin specifier string validated at runtime.
 * @param options Optional install controls such as local install mode or request cancellation.
 * @returns A promise that resolves after persisting the updated config.
 */
export const install = defaultCliApi.install;

/**
 * Reports whether a plugin is already configured for the default CLI API instance.
 *
 * @param plugin Plugin specifier string validated at runtime.
 * @param locally When `true`, checks `localPlugins` instead of `plugins`.
 * @returns `true` when the plugin is present in the selected config list.
 */
export const isInstalled = defaultCliApi.isInstalled;

/** Returns newline-delimited configured plugins or `false` when the list is empty. */
export const list = defaultCliApi.list;

/**
 * Removes a plugin entry from the persisted config for the default CLI API instance.
 *
 * @param plugin Plugin specifier string validated at runtime.
 * @returns A promise that resolves after persisting the updated config.
 */
export const uninstall = defaultCliApi.uninstall;
export {pluginSpecifier};
