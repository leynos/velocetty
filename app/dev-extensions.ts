/** @file Install optional development tools without blocking application startup.
 * start calls installDevExtensions with developmentTools to keep the optional installer outside the startup
 * path.
 */
import {createRequire} from 'node:module';
import path from 'node:path';
import {isString} from './utils/runtime-guards';

type ExtensionSource = Readonly<{
  ids: readonly string[];
  download: (id: string, forceDownload: boolean) => Promise<string>;
}>;

type ExtensionHost = Readonly<{
  isDev: boolean;
  forceDownload: boolean;
  source: () => Promise<ExtensionSource>;
  registry: () => {
    getExtension: (id: string) => {id: string} | null | undefined;
    removeExtension: (id: string) => void;
    loadExtension: (folder: string, options: {allowFileAccess: boolean}) => Promise<{name: string}>;
  };
  warn: (error: unknown) => void;
}>;

/** Example: developmentTools(app.getAppPath()) resolves the packaged downloader on demand. */
export async function developmentTools(appPath: string): Promise<ExtensionSource> {
  const {REACT_DEVELOPER_TOOLS, REDUX_DEVTOOLS} = await import('electron-devtools-installer');
  // electron-devtools-installer 3.x does not re-export this helper from its
  // public API, so it is reached through the package's `dist` subpath. That
  // package is CommonJS and its `.d.ts` describes the shape `require()` returns,
  // but `module: NodeNext` preserves a real dynamic `import()` in the emitted
  // CommonJS, which Node routes through the ESM loader and so nests the callable
  // one level deeper under `default.default`. Loading it with `createRequire`,
  // as this app does for its other CommonJS-only dependencies, keeps the
  // declared and actual shapes in agreement.
  const downloadChromeExtension: typeof import('electron-devtools-installer/dist/downloadChromeExtension.js')['default'] =
    createRequire(path.resolve(appPath, 'start.js'))(
      'electron-devtools-installer/dist/downloadChromeExtension.js'
    ).default;

  const ids = [REACT_DEVELOPER_TOOLS, REDUX_DEVTOOLS].map((tool) => (isString(tool) ? tool : tool.id));
  return {ids, download: downloadChromeExtension};
}

/** Example: a production host skips both the package loader and the session registry. */
export async function installDevExtensions(host: ExtensionHost) {
  if (!host.isDev) return [];
  let source: ExtensionSource;
  let registry: ReturnType<ExtensionHost['registry']>;
  try {
    source = await host.source();
    registry = host.registry();
  } catch (error) {
    host.warn(error);
    return [];
  }
  const {ids, download} = source;
  const results = await Promise.allSettled(
    ids.map(async (extensionId) => {
      const extensionFolder = await download(extensionId, host.forceDownload);
      const installedExtension = registry.getExtension(extensionId);
      if (installedExtension) {
        registry.removeExtension(extensionId);
      }
      const loadedExtension = await registry.loadExtension(extensionFolder, {
        allowFileAccess: true
      });
      return loadedExtension.name;
    })
  );

  for (const result of results) {
    if (result.status === 'rejected') {
      // DevTools installs can fail on Linux arm64; don't block the app from opening.
      host.warn(result.reason);
    }
  }

  return results;
}
