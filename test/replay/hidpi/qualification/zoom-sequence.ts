/** @file Validate two complete zoom cycles independently of the capture files. */
import type {Trial} from './matrix';

// WSLg runs the Linux renderer, so it uses the same startup zoom default.
const defaultZoom = {
  'linux-wayland': 1.2,
  'linux-x11': 1.2,
  wslg: 1.2,
  windows: 1,
  macos: 1
} satisfies Record<Trial['platform'], number>;

function requireZoom(actual: number, expected: number, message: string) {
  if (!Number.isFinite(actual) || Math.abs(actual - expected) > 0.001) throw new Error(message);
}

/** Example: checkZoomSequence('windows', 1, [1, 1 / 1.2, 1, 1 / 1.2, 1]) accepts the Windows default cycle. */
export function checkZoomSequence(platform: Trial['platform'], initialZoom: number, observed: readonly number[]) {
  requireZoom(initialZoom, defaultZoom[platform], 'Unexpected platform default zoom');
  const reduced = initialZoom / 1.2;
  const transitions = [reduced, initialZoom, reduced, initialZoom];
  if (observed.length !== transitions.length + 1) throw new Error('Missing zoom transition');
  requireZoom(observed[0], initialZoom, 'Initial zoom mismatch');
  for (const [index, expected] of transitions.entries()) {
    requireZoom(observed[index + 1], expected, 'Missing zoom transition');
  }
}

/** Example: five matching cycle samples still fail when they differ from the verified fixture. */
export function checkZoomCells(baseline: string, observed: readonly string[]) {
  if (observed.length !== 5 || observed.some((cells) => cells !== baseline))
    throw new Error('Cells changed under zoom');
}
