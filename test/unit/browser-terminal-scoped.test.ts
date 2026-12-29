/** @file Checks the scoped xterm aliases used by the fixture build. */
import {afterEach, expect, test} from 'bun:test';

import * as fs from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';

import {scopedPackages} from '../browser-terminal/scoped';

type ResolveCallback = Parameters<Bun.PluginBuilder['onResolve']>[1];
type ResolveArguments = Parameters<ResolveCallback>[0];

class ResolveHookCapture implements Bun.PluginBuilder {
  readonly config: Bun.BuildConfig & {plugins: Bun.BunPlugin[]} = {entrypoints: [], plugins: []};
  readonly callbacks: ResolveCallback[] = [];

  onStart(..._args: Parameters<Bun.PluginBuilder['onStart']>) {
    return this;
  }

  onEnd(..._args: Parameters<Bun.PluginBuilder['onEnd']>) {
    return this;
  }

  onBeforeParse(..._args: Parameters<Bun.PluginBuilder['onBeforeParse']>) {
    return this;
  }

  onLoad(..._args: Parameters<Bun.PluginBuilder['onLoad']>) {
    return this;
  }

  onResolve(_constraints: Parameters<Bun.PluginBuilder['onResolve']>[0], callback: ResolveCallback) {
    this.callbacks.push(callback);
    return this;
  }

  module(..._args: Parameters<Bun.PluginBuilder['module']>) {
    return this;
  }
}

const workspaces: string[] = [];

afterEach(() => {
  for (const workspace of workspaces.splice(0)) fs.rmSync(workspace, {recursive: true, force: true});
});

const createWorkspace = () => {
  const workspace = fs.mkdtempSync(path.join(tmpdir(), 'velocetty-scoped-xterm-'));
  workspaces.push(workspace);
  return workspace;
};

const installPackage = (root: string, packageName: string) => {
  const directory = path.join(root, 'node_modules', packageName);
  fs.mkdirSync(directory, {recursive: true});
  fs.writeFileSync(
    path.join(directory, 'package.json'),
    JSON.stringify({main: 'index.js', name: packageName, version: '0.0.0'}),
    'utf8'
  );
  fs.writeFileSync(path.join(directory, 'index.js'), 'export default {}', 'utf8');
};

const resolveArguments = (
  root: string,
  specifier: string,
  importer = path.join(root, 'entry.tsx')
): ResolveArguments => ({
  path: specifier,
  importer,
  namespace: '',
  resolveDir: root,
  kind: 'import-statement'
});

test('resolves every scoped xterm dependency and the DOM fallback alias', () => {
  const root = createWorkspace();
  for (const packageName of ['@xterm/xterm', '@xterm/addon-fit', '@xterm/addon-webgl']) {
    installPackage(root, packageName);
  }
  const css = path.join(root, 'node_modules', '@xterm/xterm/css/xterm.css');
  fs.mkdirSync(path.dirname(css), {recursive: true});
  fs.writeFileSync(css, '', 'utf8');

  const builder = new ResolveHookCapture();
  void scopedPackages(root).setup(builder);
  const resolveXterm = builder.callbacks.at(0);
  const resolveFallback = builder.callbacks.at(1);
  if (!resolveXterm || !resolveFallback) throw new Error('scoped fixture resolvers were not registered');

  for (const [specifier, target] of [
    ['xterm', '@xterm/xterm'],
    ['xterm-addon-fit', '@xterm/addon-fit'],
    ['xterm-addon-webgl', '@xterm/addon-webgl'],
    ['xterm/css/xterm.css', '@xterm/xterm/css/xterm.css']
  ]) {
    expect(resolveXterm(resolveArguments(root, specifier))).toEqual({path: Bun.resolveSync(target, root)});
  }

  const fixtureEntry = path.resolve(import.meta.dir, '../browser-terminal/entry.tsx');
  expect(resolveFallback(resolveArguments(root, './fallback', fixtureEntry))).toEqual({
    path: path.resolve(import.meta.dir, '../browser-terminal/dom-fallback.ts')
  });
  expect(() => resolveXterm(resolveArguments(root, 'xterm-addon-unknown'))).toThrow(
    'Unmapped xterm dependency: xterm-addon-unknown'
  );
});
