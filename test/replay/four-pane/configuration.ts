/**
 * @file Validate the four-pane runner's command-line and environment inputs.
 * run.ts parses these values once and passes the resulting configuration to
 * the driver, workload schedule and recovery steps.
 */
export type FourPaneConfig = Readonly<{
  binary: string;
  folder: string;
  backend: 'gpu-off' | 'swiftshader';
  seconds: number;
  baudDir: string | null;
}>;

/** Example: parseRunConfig(['app', 'evidence', 'gpu-off'], {}) returns a zero-duration config. */
export function parseRunConfig(
  args: readonly string[],
  environment: Readonly<Record<string, string | undefined>>
): FourPaneConfig {
  const {binary, folder, backend} = parseTarget(args);
  const seconds = parseDuration(args[3]);
  const baudDir = parseBaudDir(environment.BAUD_DIR, seconds);
  return {binary, folder, backend, seconds, baudDir};
}

function parseTarget(args: readonly string[]) {
  const binary = args[0];
  const folder = args[1];
  const backend = parseBackend(args[2]);
  if (!binary) throw new Error('Pass executable, new evidence folder and gpu-off or swiftshader');
  if (!folder) throw new Error('Pass executable, new evidence folder and gpu-off or swiftshader');
  return {binary, folder, backend};
}

function parseBackend(value: string | undefined): FourPaneConfig['backend'] {
  if (value === 'gpu-off' || value === 'swiftshader') return value;
  throw new Error('Pass executable, new evidence folder and gpu-off or swiftshader');
}

function parseDuration(value: string | undefined) {
  const seconds = Number(value ?? 0);
  if (!Number.isInteger(seconds)) throw new Error('Expected 0–1800 seconds');
  if (seconds < 0 || seconds > 1800) throw new Error('Expected 0–1800 seconds');
  return seconds;
}

function parseBaudDir(value: string | undefined, seconds: number) {
  const baudDir = value ?? null;
  if (seconds > 0 && !baudDir) throw new Error('Set BAUD_DIR to the reviewed workload directory');
  return baudDir;
}
