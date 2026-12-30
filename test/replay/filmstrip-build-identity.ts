/**
 * @file Identify the exact renderer artifact and xterm capabilities in a run.
 * Callers provide the digest port so this policy can be checked without file
 * system access or an Electron launch.
 */
import {createHash} from 'node:crypto';
import {createReadStream} from 'node:fs';
import path from 'node:path';
import type {Page, ElectronApplication} from 'playwright';
import type {Revision} from './filmstrip';

export type RuntimeCapabilities = Readonly<{hasInput: boolean; hasSynchronizedOutputMode: boolean}>;
export type BuildIdentity = Readonly<{
  packaged: boolean;
  artifact: Readonly<{kind: 'app.asar' | 'renderer/bundle.js'; path: string; sha256: string}>;
  xterm: Readonly<{generation: Revision; capabilities: RuntimeCapabilities}>;
}>;
export type ArtifactDigest = (file: string) => Promise<string>;
export type BuildIdentityRequest = Readonly<{
  app: ElectronApplication;
  page: Page;
  entry: string;
  expectedGeneration: Revision;
}>;
export type BuildIdentityReader = (request: BuildIdentityRequest) => Promise<BuildIdentity>;

/** Example: distinguish xterm.js 5.5 by input support without synchronized output mode. */
export function revisionFromCapabilities(capabilities: RuntimeCapabilities): Revision {
  if (capabilities.hasSynchronizedOutputMode) return '6.0';
  return capabilities.hasInput ? '5.5' : '5.3';
}

/** Example: refuse a `5.3` label when runtime features identify xterm.js 6.0. */
export function requireMatchingRevision(expected: Revision, capabilities: RuntimeCapabilities): Revision {
  const observed = revisionFromCapabilities(capabilities);
  if (observed !== expected) {
    throw new Error(`xterm.js generation mismatch: labelled ${expected}, running ${observed}`);
  }
  return observed;
}

/** Example: packaged app roots resolve to app.asar; development roots resolve to renderer/bundle.js. */
export function artifactPathFor(entry: string, appPath: string): string {
  if (entry === 'packaged') {
    if (path.basename(appPath) !== 'app.asar') throw new Error(`Expected packaged app.asar, got ${appPath}`);
    return appPath;
  }
  return path.resolve(appPath, 'renderer', 'bundle.js');
}

/** Example: digestArtifact returns a stable hexadecimal SHA-256 for one loaded artifact. */
export async function digestArtifact(file: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

/** Example: createBuildIdentityReader closes over the filesystem digest adapter. */
export function createBuildIdentityReader(digest: ArtifactDigest): BuildIdentityReader {
  return async ({app, page, entry, expectedGeneration}) => {
    const location = await app.evaluate(({app: electron}) => ({
      appPath: electron.getAppPath(),
      packaged: electron.isPackaged
    }));
    const expectedPackaged = entry === 'packaged';
    if (location.packaged !== expectedPackaged) {
      throw new Error(`Expected packaged=${expectedPackaged}, running packaged=${location.packaged}`);
    }
    const artifactPath = artifactPathFor(entry, location.appPath);
    const sha256 = await digest(artifactPath);
    const capabilities = await page.evaluate(() => {
      const {term} = globalThis.__baudProbe;
      return {
        hasInput: Reflect.has(term, 'input'),
        hasSynchronizedOutputMode: Reflect.has(term.modes, 'synchronizedOutputMode')
      };
    });
    const generation = requireMatchingRevision(expectedGeneration, capabilities);
    return {
      packaged: location.packaged,
      artifact: {
        kind: expectedPackaged ? 'app.asar' : 'renderer/bundle.js',
        path: artifactPath,
        sha256
      },
      xterm: {generation, capabilities}
    };
  };
}

/** Example: identifyBuild checks packaging, hashes the loaded artifact and verifies runtime capabilities. */
export function identifyBuild(request: BuildIdentityRequest & Readonly<{digest: ArtifactDigest}>) {
  const {digest, ...identityRequest} = request;
  return createBuildIdentityReader(digest)(identityRequest);
}
