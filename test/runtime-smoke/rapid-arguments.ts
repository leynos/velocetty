/**
 * @file Parse the rapid replay command's small positional argument surface.
 * Kept free of Electron and Playwright imports so its contract stays unit-testable.
 */
import type {RecoveryMode} from '../replay/surfaces';

export type RapidMode = 'visible' | RecoveryMode;

const modes = ['visible', 'hidden', 'minimized', 'over-pool'] as const;

function isRapidMode(value: string): value is RapidMode {
  return modes.some((mode) => mode === value);
}

/** Example: parseRapidArguments(['evidence/rapid', 'hidden']) selects a hidden-tab run. */
export function parseRapidArguments(args: readonly string[]) {
  const [destination, requestedMode = 'visible'] = args;
  if (!destination || args.length > 2) throw new Error('Pass an evidence directory and at most one mode');
  if (!isRapidMode(requestedMode)) throw new Error(`Unknown rapid mode: ${requestedMode}`);
  return {destination, mode: requestedMode};
}
