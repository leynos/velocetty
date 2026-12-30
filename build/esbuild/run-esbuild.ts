/** @file Builds renderer/CLI bundles with esbuild and handles watch mode. */
import {copyFile, mkdir} from 'node:fs/promises';
import path from 'node:path';
import {isObject, isString} from '@shared/types/guards';

import {build, context, type BuildContext, type BuildOptions, type Plugin, type PluginBuild} from 'esbuild';

import {ensureDirectoryPath} from '../../bin/shared/ensure-directory-path.js';
import {copyHyperAppArtifacts, copyRendererArtifacts} from './copy-artefacts';
import {createIgnoreImportsPlugin} from './esbuild-plugins/ignore-imports-plugin';
import {createNodeBuiltinsPlugin} from './esbuild-plugins/node-builtins-plugin';
import postcssPlugin from '@chialab/esbuild-plugin-postcss';

export type BuildMode = 'development' | 'production';
export type BuildTarget = 'hyper-app' | 'renderer' | 'cli';
export type PreloadBuildKind = 'production' | 'e2e';
type PreloadBuildTarget = Readonly<{rootDir: string; kind: PreloadBuildKind}>;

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
  runWatch: (context: TargetExecutionContext) => Promise<BuildContext[]>;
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

export const createRendererBuildOptions = (mode: BuildMode, rootDir: string): BuildOptions => {
  const baseBuildOptions = createBaseBuildOptions(mode, rootDir);

  return {
    ...baseBuildOptions,
    entryPoints: [path.join(rootDir, 'lib', 'index.tsx')],
    outfile: path.join(rootDir, 'dist', 'app', 'renderer', 'bundle.js'),
    platform: 'browser',
    nodePaths: [path.resolve('node_modules')],
    alias: {
      ...baseBuildOptions.alias,
      'xterm-addon-ligatures': path.join(rootDir, 'node_modules/xterm-addon-ligatures/src/LigaturesAddon.ts'),
      'font-ligatures': path.join(rootDir, 'lib/utils/browser-fonts.ts')
    },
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
    plugins: [createPostcssPluginWithoutModules(), createIgnoreImportsPlugin()]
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

const preloadOutputPath = ({rootDir, kind}: PreloadBuildTarget): string =>
  path.join(rootDir, 'dist', 'app', kind === 'production' ? 'preload.cjs' : 'preload.e2e.cjs');

/** Creates the isolated Electron bundle for one preload entry point. */
export const createPreloadBuildOptions = ({rootDir, kind}: PreloadBuildTarget): BuildOptions => ({
  entryPoints: [path.join(rootDir, 'preload', kind === 'production' ? 'index.ts' : 'e2e.ts')],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  external: ['electron'],
  outfile: preloadOutputPath({rootDir, kind})
});

async function bundlePreloads(rootDir: string) {
  for (const kind of ['production', 'e2e'] as const) {
    const target = {rootDir, kind};
    await mkdir(path.dirname(preloadOutputPath(target)), {recursive: true});
    await build(createPreloadBuildOptions(target));
  }
}

/** Watch both isolated preload entry points so a shared dependency refreshes both. */
export async function watchPreloads(rootDir: string): Promise<BuildContext[]> {
  const contexts: BuildContext[] = [];
  try {
    for (const kind of ['production', 'e2e'] as const) {
      const target = {rootDir, kind};
      await mkdir(path.dirname(preloadOutputPath(target)), {recursive: true});
      contexts.push(await watchBuild(createPreloadBuildOptions(target)));
    }
    return contexts;
  } catch (error) {
    await Promise.all(contexts.map((buildContext) => buildContext.dispose()));
    throw error;
  }
}

const createTargetDescriptors = (): Record<BuildTarget, TargetDescriptor> => {
  return {
    'hyper-app': {
      runOneShot: async ({rootDir}) => {
        await copyHyperAppArtifacts({rootDir});
      },
      runWatch: async ({rootDir}) => {
        await copyHyperAppArtifacts({rootDir});
        return [];
      }
    },
    renderer: {
      runOneShot: async ({mode, rootDir}) => {
        await bundlePreloads(rootDir);
        await copyRendererArtifacts({rootDir});
        await build(createRendererBuildOptions(mode, rootDir));
        await mirrorRendererBundleToDistLib(rootDir);
      },
      runWatch: async ({mode, rootDir}) => {
        await copyRendererArtifacts({rootDir});
        const preloads = await watchPreloads(rootDir);
        try {
          return [...preloads, await watchBuild(createRendererBuildOptions(mode, rootDir))];
        } catch (error) {
          await Promise.all(preloads.map((buildContext) => buildContext.dispose()));
          throw error;
        }
      }
    },
    cli: {
      runOneShot: async ({mode, rootDir}) => {
        await build(createCliBuildOptions(mode, rootDir));
      },
      runWatch: async ({mode, rootDir}) => {
        return [await watchBuild(createCliBuildOptions(mode, rootDir))];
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
    contexts.push(...(await descriptors[target].runWatch({mode: options.mode, rootDir})));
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
const createPostcssPluginWithoutModules = (): Plugin => {
  const basePlugin = postcssPlugin();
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
