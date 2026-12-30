/**
 * @file Exercise renderer entry discovery against disk using an isolated plug-in root.
 * Only loaded packages with a regular browser module may contribute a file URL.
 */
import {expect, mock, test} from 'bun:test';
import {mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import paths from 'node:path';
import {pathToFileURL} from 'node:url';
import {createPluginLoader, type PluginModule} from '../../app/plugins-load';
import {windowSnapshot} from '@shared/ipc/responses';
import {registerModuleMock} from '../testUtils/mock-module';

test('renderer entries require loaded plug-ins and regular files', async () => {
  const root = mkdtempSync(paths.join(tmpdir(), 'renderer entries '));
  try {
    const loaded = ['installed', 'missing', 'directory', 'linked'];
    const path = (name: string) => paths.join(root, name);
    const entry = (name: string) => paths.join(path(name), 'renderer.mjs');
    for (const name of [...loaded, 'unloaded']) mkdirSync(path(name));
    writeFileSync(entry('installed'), 'export default {};');
    writeFileSync(entry('unloaded'), 'export default {};');
    mkdirSync(entry('directory'));
    // Windows runners without developer mode can create directory junctions.
    if (process.platform === 'win32') symlinkSync(entry('directory'), entry('linked'), 'junction');
    else symlinkSync(entry('installed'), entry('linked'));
    registerModuleMock('../../app/plugins', () => ({
      getLoadedPluginDirectories: () => loaded.map((name) => ({root: path(name), version: '1.2.3'}))
    }));
    const {rendererEntries} = await import('../../app/renderer-entries');
    const warnings: string[] = [];
    expect(
      rendererEntries(
        (warning) => warnings.push(warning),
        (file) => {
          if (file === entry('directory')) throw Object.assign(new Error(file), {code: 'EACCES'});
          return file === entry('installed');
        }
      )
    ).toEqual([{name: 'installed', version: '1.2.3', url: pathToFileURL(entry('installed')).href}]);
    expect(warnings).toEqual(['Unable to inspect browser decorator entry.']);
    expect(rendererEntries()).toEqual([
      {name: 'installed', version: '1.2.3', url: pathToFileURL(entry('installed')).href}
    ]);
  } finally {
    mock.restore();
    rmSync(root, {recursive: true, force: true});
  }
});

test('renderer entries use successful plugin paths, including browser-only modules', async () => {
  const root = mkdtempSync(paths.join(tmpdir(), 'renderer duplicate plugin names '));
  try {
    const failed = paths.join(root, 'first', 'same-name');
    const loaded = paths.join(root, 'second', 'same-name');
    for (const directory of [failed, loaded]) mkdirSync(directory, {recursive: true});
    const rendererFile = paths.join(loaded, 'renderer.mjs');
    writeFileSync(paths.join(failed, 'renderer.mjs'), 'export default {};');
    writeFileSync(rendererFile, 'export default {};');
    let version: string | number = '1.2.3';

    const load = createPluginLoader<PluginModule>({
      availableExtensions: new Set(['decorateConfig']),
      log: () => {},
      notify: () => {},
      requireModule: <Module>(request: string): Module => {
        if (request === loaded) {
          // SAFETY: The empty export is the browser-only fixture under test.
          return {} as Module;
        }
        if (request === paths.join(loaded, 'package.json')) {
          // SAFETY: This exact fixture request resolves to its declared manifest.
          // SAFETY: The fixture checks an untrusted manifest value at runtime.
          return {version} as Module;
        }
        throw Object.assign(new Error('missing module'), {code: 'MODULE_NOT_FOUND'});
      },
      warn: () => {}
    });
    load([failed, loaded]);
    registerModuleMock('../../app/plugins', () => ({getLoadedPluginDirectories: load.directories}));

    const {rendererEntries} = await import('../../app/renderer-entries');
    expect(rendererEntries()).toEqual([{name: 'same-name', version: '1.2.3', url: pathToFileURL(rendererFile).href}]);
    version = 1;
    load([loaded]);
    const entries = rendererEntries();
    expect(entries).toEqual([{name: 'same-name', version: null, url: pathToFileURL(rendererFile).href}]);
    expect(windowSnapshot.shape.entries.parse(entries)).toEqual(entries);
  } finally {
    mock.restore();
    rmSync(root, {recursive: true, force: true});
  }
});
