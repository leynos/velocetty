/**
 * @file Compose bounded Sixel setup for the terminal renderer.
 *
 * `lib/components/term.tsx` must load image support through `loadImages` so
 * the xterm-addon-image 0.5 parser handler is guarded before output arrives.
 */

import {
  createGuardState,
  type GuardState,
  installSixelFinalizerGuard,
  findSixelHandler,
  reportRegistryMismatch,
  type SixelDiagnosticReporter
} from './sixel-handler-adapter';
import {DEFAULT_SIXEL_LIMITS, type SixelLimits} from './sixel-raster-policy';

type DisposableAddon = {dispose: () => void};
type ImageTerminal<T extends DisposableAddon> = {loadAddon(addon: T): void};
type SixelAddonConstructor<T extends DisposableAddon> = new (options: {pixelLimit: number}) => T;

export type SixelProtectionResult =
  | Readonly<{status: 'guarded' | 'already-guarded'}>
  | Readonly<{status: 'unsupported'; reason: 'registry-contract-mismatch'}>;

export type SixelLoadResult =
  | Readonly<{status: 'disabled'}>
  | Readonly<{status: 'loaded'}>
  | Readonly<{status: 'unsupported'; reason: 'registry-contract-mismatch'}>;

export type SixelLoadOptions = Readonly<{
  state?: GuardState;
  limits?: SixelLimits;
  report?: SixelDiagnosticReporter;
}>;

// An add-on can be registered again on the same terminal. Reuse its guard
// without extending the lifetime of a closed terminal.
const terminalGuards = new WeakMap<ImageTerminal<DisposableAddon>, GuardState>();

function guardFor(terminal: ImageTerminal<DisposableAddon>): GuardState {
  const existing = terminalGuards.get(terminal);
  if (existing) return existing;
  const state = createGuardState();
  terminalGuards.set(terminal, state);
  return state;
}

/**
 * Read the terminal's default guard without creating it or resetting counters.
 * Explicit states belong to their callers and never replace the default.
 *
 * @returns A frozen copy of the counters, or undefined before the first default setup.
 * @example
 * const disabled = readSixelMetrics(terminal)?.disabledHandlers ?? 0;
 */
export function readSixelMetrics(terminal: ImageTerminal<DisposableAddon>) {
  const state = terminalGuards.get(terminal);
  return state ? Object.freeze(state.metrics.snapshot()) : undefined;
}

const reportSixelWarning: SixelDiagnosticReporter = (diagnostic) => {
  console.warn(`[sixel] ${diagnostic.category}`, diagnostic);
};

/** Inspect and guard an activated image add-on's registered Sixel finalizer.
 *
 * @param addon - Activated image add-on instance.
 * @param options - Terminal guard state, optional bounds and a diagnostic sink.
 * @returns Whether the Sixel parser handler is guarded or incompatible.
 *
 * @example
 * const result = protectImages(addon, {state: createGuardState()});
 * if (result.status === 'unsupported') addon.dispose();
 */
export function protectImages(
  addon: DisposableAddon,
  options: SixelLoadOptions & {readonly state: GuardState}
): SixelProtectionResult {
  const limits = options.limits ?? DEFAULT_SIXEL_LIMITS;
  const report = options.report ?? reportSixelWarning;
  const {state} = options;
  const registration = findSixelHandler(addon);
  if (registration.status === 'unsupported') {
    reportRegistryMismatch(addon, report, state);
    return registration;
  }

  const result = installSixelFinalizerGuard(registration.handler, limits, report, state);
  return {status: result.status === 'installed' ? 'guarded' : 'already-guarded'};
}

/** Load image support and protect the registered Sixel handler before output.
 *
 * @param terminal - Terminal receiving the add-on.
 * @param enabled - Whether the user's imageSupport setting is enabled.
 * @param Images - Add-on constructor, injected to keep this composition testable.
 * @param options - Optional bounds and a bounded diagnostic sink.
 * @returns The explicit image-support setup outcome.
 *
 * @example
 * loadImages(terminal, true, ImageAddon); // {status: 'loaded'}
 */
export function loadImages<T extends DisposableAddon>(
  terminal: ImageTerminal<T>,
  enabled: boolean,
  Images: SixelAddonConstructor<T>,
  options: SixelLoadOptions = {}
): SixelLoadResult {
  if (!enabled) return {status: 'disabled'};

  const limits = options.limits ?? DEFAULT_SIXEL_LIMITS;
  const images = new Images({pixelLimit: limits.pixels});
  terminal.loadAddon(images);

  const protection = protectImages(images, {...options, state: options.state ?? guardFor(terminal)});
  if (protection.status === 'unsupported') {
    images.dispose();
    return protection;
  }
  return {status: 'loaded'};
}
