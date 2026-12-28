/** @file Builds renderer/CLI bundles with esbuild and handles watch mode. */
import {copyFile, mkdir} from 'node:fs/promises';
import path from 'node:path';
import {isObject, isString} from '@shared/types/guards';

import {build, context, type BuildContext, type BuildOptions, type Plugin, type PluginBuild} from 'esbuild';

import {ensureDirectoryPath} from '../../bin/shared/ensure-directory-path.js';
import {copyHyperAppArtifacts, copyRendererArtifacts} from './copy-artefacts';
import {createIgnoreImportsPlugin} from './esbuild-plugins/ignore-imports-plugin';
import {createNodeBuiltinsPlugin} from './esbuild-plugins/node-builtins-plugin';
import {createRendererExternalsPlugin} from './esbuild-plugins/renderer-externals-plugin';
import {registerParcelWasm, shouldRegisterParcelWasm} from './parcel-wasm';

type BuildHost = Pick<NodeJS.Process, 'platform' | 'arch'> & {
  readonly env?: Readonly<Record<string, string | undefined>>;
};
type RendererPorts = {register: () => Promise<void>; load: () => Promise<Plugin>};
const rendererPorts: RendererPorts = {
  register: () => registerParcelWasm(),
  load: async () => {
    const {default: postcss} = await import('@chialab/esbuild-plugin-postcss');
    return postcss();
  }
};

export type BuildMode = 'development' | 'production';
export type BuildTarget = 'hyper-app' | 'renderer' | 'cli';

type RunEsbuildOptions = {
  mode: BuildMode;
  watch: boolean;
  targets: BuildTarget[];
  rootDir?: string;
};

type TargetExecutionContext = {
  mode: BuildMode;
  rootDir: string;
};

type TargetDescriptor = {
  runOneShot: (context: TargetExecutionContext) => Promise<void>;
  runWatch: (context: TargetExecutionContext) => Promise<BuildContext | null>;
};

const isProductionMode = (mode: BuildMode) => mode === 'production';

const createBaseBuildOptions = (mode: BuildMode, rootDir: string): BuildOptions => {
  return {
    absWorkingDir: rootDir,
    bundle: true,
    minify: isProductionMode(mode),
    legalComments: isProductionMode(mode) ? 'none' : 'inline',
    resolveExtensions: ['.tsx', '.ts', '.jsx', '.js', '.d.ts', '.json'],
    loader: {
      '.d.ts': 'ts',
      '.json': 'json'
    },
    define: {
      'process.env.NODE_ENV': JSON.stringify(mode)
    },
    // TypeScript path alias resolution matching tsconfig.json paths
    alias: {
      '@shared': path.join(rootDir, 'shared/src'),
      '@app': path.join(rootDir, 'app'),
      '@lib': path.join(rootDir, 'lib')
    }
  };
};

/** Example: await initializeRendererPostcss(process) before creating renderer options. */
export async function initializeRendererPostcss(
  host: BuildHost,
  ports: RendererPorts = rendererPorts
): Promise<Plugin> {
  if (shouldRegisterParcelWasm(host.platform, host.arch)) await ports.register();
  return ports.load();
}

/** Example: createRendererBuildOptions('production', root, host, postcss) uses an initialized plugin. */
export const createRendererBuildOptions = (
  mode: BuildMode,
  rootDir: string,
  host: BuildHost,
  postcss: Plugin
): BuildOptions => {
  // Stock Electron snapshots lack the virtual relative modules. Keep shared
  // bare imports external so plug-ins use the same React instance.
  const stockSnapshot = host.env?.SKIP_V8_SNAPSHOT_COPY === '1' || (host.platform === 'win32' && host.arch === 'arm64');
  const baseBuildOptions = createBaseBuildOptions(mode, rootDir);

  return {
    ...baseBuildOptions,
    entryPoints: [path.join(rootDir, 'lib', 'index.tsx')],
    outfile: path.join(rootDir, 'dist', 'app', 'renderer', 'bundle.js'),
    platform: 'browser',
    format: 'iife',
    target: ['es2023'],
    // Enable 'style' and 'module' conditions for Tailwind CSS v4 package exports
    conditions: ['style', 'module'],
    sourcemap: isProductionMode(mode) ? 'external' : 'linked',
    loader: {
      ...baseBuildOptions.loader,
      '.css': 'css',
      '.module.css': 'local-css'
    },
    plugins: [
      createPostcssPluginWithoutModules(postcss),
      createRendererExternalsPlugin({snapshotDependencies: stockSnapshot ? 'bundle' : 'external'}),
      createNodeBuiltinsPlugin(),
      createIgnoreImportsPlugin()
    ]
  };
};

export const createCliBuildOptions = (mode: BuildMode, rootDir: string): BuildOptions => {
  const baseBuildOptions = createBaseBuildOptions(mode, rootDir);

  return {
    ...baseBuildOptions,
    entryPoints: [path.join(rootDir, 'cli', 'index.ts')],
    outfile: path.join(rootDir, 'bin', 'cli.js'),
    platform: 'node',
    // CLI output must stay CommonJS because it is invoked in Node/Electron
    // contexts that load it via require semantics without ESM package mode.
    format: 'cjs',
    target: ['node24'],
    // Under `format: 'cjs'` esbuild cannot express `import.meta.url` and
    // substitutes an empty object, so `fileURLToPath(import.meta.url)` would
    // receive `undefined` and throw while the bundle loads. ES modules are the
    // house idiom for resolving a module's own location, so rather than
    // rewriting the source to a CommonJS global, the banner below derives an
    // equivalent URL from `__filename` and `define` points `import.meta.url` at
    // it. Both source and bundle then agree on the CLI's real directory.
    banner: {
      js: 'const __importMetaUrl = require("node:url").pathToFileURL(__filename).href;'
    },
    define: {
      ...baseBuildOptions.define,
      'import.meta.url': '__importMetaUrl'
    },
    sourcemap: isProductionMode(mode) ? false : 'linked',
    plugins: [createNodeBuiltinsPlugin(), createIgnoreImportsPlugin()]
  };
};

const targetExecutionOrder: BuildTarget[] = ['hyper-app', 'renderer', 'cli'];

const watchBuild = async (options: BuildOptions): Promise<BuildContext> => {
  const buildContext = await context(options);
  await buildContext.watch();
  return buildContext;
};

const mirrorRendererBundleToDistLib = async (rootDir: string) => {
  const rendererOutputDir = path.join(rootDir, 'dist', 'app', 'renderer');
  const distLibDir = path.join(rootDir, 'dist', 'lib');
  const rendererBundleFiles = ['bundle.js', 'bundle.js.map', 'bundle.css', 'bundle.css.map'];
  const optionalRendererBundleFiles = new Set(['bundle.js.map', 'bundle.css', 'bundle.css.map']);

  await mkdir(distLibDir, {recursive: true});
  await Promise.all(
    rendererBundleFiles.map(async (fileName) => {
      try {
        await copyFile(path.join(rendererOutputDir, fileName), path.join(distLibDir, fileName));
      } catch (error) {
        // `isObject` narrows to `object`, which declares no properties; the
        // `in` check is what gives the narrowed value a `code` to read.
        const errorCode = isObject(error) && 'code' in error && isString(error.code) ? error.code : undefined;
        if (errorCode === 'ENOENT' && optionalRendererBundleFiles.has(fileName)) {
          return;
        }

        throw error;
      }
    })
  );
};

/** Example: createRendererTarget(process).runWatch(context) initializes only the selected renderer. */
export function createRendererTarget(host: BuildHost, ports: RendererPorts = rendererPorts): TargetDescriptor {
  return {
    runOneShot: async ({mode, rootDir}) => {
      const postcss = await initializeRendererPostcss(host, ports);
      await copyRendererArtifacts({rootDir});
      await build(createRendererBuildOptions(mode, rootDir, host, postcss));
      await mirrorRendererBundleToDistLib(rootDir);
    },
    runWatch: async ({mode, rootDir}) => {
      const postcss = await initializeRendererPostcss(host, ports);
      await copyRendererArtifacts({rootDir});
      return watchBuild(createRendererBuildOptions(mode, rootDir, host, postcss));
    }
  };
}

const createTargetDescriptors = (): Record<BuildTarget, TargetDescriptor> => {
  return {
    'hyper-app': {
      runOneShot: async ({rootDir}) => {
        await copyHyperAppArtifacts({rootDir});
      },
      runWatch: async ({rootDir}) => {
        await copyHyperAppArtifacts({rootDir});
        return null;
      }
    },
    renderer: createRendererTarget(process),
    cli: {
      runOneShot: async ({mode, rootDir}) => {
        await build(createCliBuildOptions(mode, rootDir));
      },
      runWatch: async ({mode, rootDir}) => {
        return watchBuild(createCliBuildOptions(mode, rootDir));
      }
    }
  };
};

const runTargets = async (options: RunEsbuildOptions) => {
  const rootDir = options.rootDir ?? process.cwd();
  await ensureDirectoryPath(path.join(rootDir, 'dist'));
  const targetSet = new Set(options.targets);
  const descriptors = createTargetDescriptors();

  if (!options.watch) {
    const oneShotBuilds = targetExecutionOrder.flatMap((target) =>
      targetSet.has(target) ? [descriptors[target].runOneShot({mode: options.mode, rootDir})] : []
    );
    await Promise.all(oneShotBuilds);
    return;
  }

  const contexts: BuildContext[] = [];
  for (const target of targetExecutionOrder) {
    if (!targetSet.has(target)) {
      continue;
    }
    const watchContext = await descriptors[target].runWatch({mode: options.mode, rootDir});
    if (watchContext) {
      contexts.push(watchContext);
    }
  }

  const closeAllContexts = async () => {
    await Promise.all(contexts.map((buildContext) => buildContext.dispose()));
  };

  process.on('SIGINT', () => {
    void closeAllContexts().finally(() => {
      process.exitCode = 0;
    });
  });
  process.on('SIGTERM', () => {
    void closeAllContexts().finally(() => {
      process.exitCode = 0;
    });
  });

  await new Promise<void>(() => {
    // Keep process alive for watch mode.
  });
};

/** Runs the selected esbuild targets in watch or one-shot mode. */
export const runEsbuild = async (options: RunEsbuildOptions) => {
  await runTargets(options);
};

/**
 * Creates a PostCSS plugin that intercepts handler registrations and re-registers
 * all captured handlers with the original build.onLoad. This allows the PostCSS
 * plugin to run while preserving proper handler chaining.
 *
 * @returns An esbuild plugin that wraps and re-emits captured PostCSS handlers.
 */
const createPostcssPluginWithoutModules = (basePlugin: Plugin): Plugin => {
  return {
    ...basePlugin,
    name: 'postcss-no-modules',
    setup(build) {
      const originalOnLoad = build.onLoad.bind(build);
      const onLoadCallbacks: Array<{filter: RegExp; namespace: string | undefined; callback: OnLoadCallback}> = [];

      // Intercept onLoad registrations - capture but don't register yet
      build.onLoad = (options: {filter: RegExp; namespace?: string}, callback: OnLoadCallback) => {
        onLoadCallbacks.push({filter: options.filter, namespace: options.namespace, callback});
        // Don't call originalOnLoad here - we want the wrapper to be the only handler
      };

      try {
        // Call base plugin setup
        void basePlugin.setup(build);
      } finally {
        // Always restore original onLoad, even if an exception occurred
        build.onLoad = originalOnLoad;
      }

      // Re-register captured handlers with the original onLoad
      for (const {filter, namespace, callback} of onLoadCallbacks) {
        build.onLoad({filter, namespace}, callback);
      }
    }
  };
};

/** Type for esbuild onLoad callbacks, extracted from PluginBuild['onLoad'] */
type OnLoadCallback = Parameters<PluginBuild['onLoad']>[1];
