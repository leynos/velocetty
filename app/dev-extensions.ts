/** @file Install optional development tools without blocking application startup. */
import {createRequire} from 'node:module';
import path from 'node:path';
import {app, session} from 'electron';
import {isString} from './utils/runtime-guards';

/** Example: installDevExtensions(false) resolves without downloading extensions. */
export async function installDevExtensions(isDev: boolean) {
  if (!isDev) {
    return [];
  }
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
    createRequire(path.resolve(app.getAppPath(), 'start.js'))(
      'electron-devtools-installer/dist/downloadChromeExtension.js'
    ).default;

  const extensions = [REACT_DEVELOPER_TOOLS, REDUX_DEVTOOLS];
  const forceDownload = Boolean(process.env.UPGRADE_EXTENSIONS);

  const results = await Promise.allSettled(
    extensions.map(async (extensionReference) => {
      const extensionId = isString(extensionReference) ? extensionReference : extensionReference.id;
      const extensionFolder = await downloadChromeExtension(extensionId, forceDownload);
      const installedExtension = session.defaultSession.extensions.getExtension(extensionId);
      if (installedExtension) {
        session.defaultSession.extensions.removeExtension(extensionId);
      }
      const loadedExtension = await session.defaultSession.extensions.loadExtension(extensionFolder, {
        allowFileAccess: true
      });
      return loadedExtension.name;
    })
  );

  for (const result of results) {
    if (result.status === 'rejected') {
      // DevTools installs can fail on Linux arm64; don't block the app from opening.
      console.warn('DevTools extension install failed:', result.reason);
    }
  }

  return results;
}
