/** @file Resolve plugin installation tools without Windows working-directory search. */
import path from 'node:path';

type Candidates = {
  platform: NodeJS.Platform;
  override: string | undefined;
  bundled: string;
  available: (file: string) => boolean;
};

// Rooted paths without a drive still depend on the inherited drive.
function isWindowsExecutable(file: string): boolean {
  return path.win32.isAbsolute(file) && /^[a-z]:/i.test(file) && path.win32.extname(file).toLowerCase() === '.exe';
}

/** Example: an unavailable override falls back to the packaged Bun executable. */
export function resolvePluginRuntime({platform, override, bundled, available}: Candidates): string | undefined {
  for (const candidate of [override, bundled]) {
    if (!candidate) continue;
    if (platform === 'win32' && !isWindowsExecutable(candidate)) continue;
    if (available(candidate)) return candidate;
  }
  return platform === 'win32' ? undefined : 'bun';
}
