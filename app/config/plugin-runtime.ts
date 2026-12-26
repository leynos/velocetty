/** @file Resolve plugin installation tools without Windows working-directory search. */
import path from 'node:path';

type Candidates = {
  platform: NodeJS.Platform;
  override: string | undefined;
  bundled: string;
  available: (file: string) => boolean;
};

/** Example: an unavailable override falls back to the packaged Bun executable. */
export function resolvePluginRuntime({platform, override, bundled, available}: Candidates): string | undefined {
  for (const candidate of [override, bundled]) {
    if (!candidate) continue;
    if (platform === 'win32') {
      // A rooted path without a drive still depends on the inherited drive.
      if (!path.win32.isAbsolute(candidate) || !/^[a-z]:/i.test(candidate)) continue;
      if (path.win32.extname(candidate).toLowerCase() !== '.exe') continue;
    }
    if (available(candidate)) return candidate;
  }
  return platform === 'win32' ? undefined : 'bun';
}
