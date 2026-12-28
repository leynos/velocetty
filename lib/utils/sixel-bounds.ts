/**
 * @file Compose bounded Sixel setup for the terminal renderer.
 *
 * `lib/components/term.tsx` must load image support through `loadImages` so
 * the xterm-addon-image 0.5 parser handler is guarded before output arrives.
 */

import {
  installSixelFinalizerGuard,
  findSixelHandler,
  reportRegistryMismatch,
  type SixelDiagnosticReporter
} from './sixel-handler-adapter';
import {DEFAULT_SIXEL_LIMITS, type SixelLimits} from './sixel-raster-policy';

type DisposableAddon = {dispose: () => void};
type SixelAddonConstructor<T extends DisposableAddon> = new (options: {pixelLimit: number}) => T;

export type SixelProtectionResult =
  | Readonly<{status: 'guarded'}>
  | Readonly<{status: 'unsupported'; reason: 'registry-contract-mismatch'}>;

export type SixelLoadResult =
  | Readonly<{status: 'disabled'}>
  | Readonly<{status: 'loaded'}>
  | Readonly<{status: 'unsupported'; reason: 'registry-contract-mismatch'}>;

export type SixelLoadOptions = Readonly<{
  limits?: SixelLimits;
  report?: SixelDiagnosticReporter;
}>;

const reportSixelWarning: SixelDiagnosticReporter = (diagnostic) => {
  console.warn(`[sixel] ${diagnostic.category}`, diagnostic);
};

/** Inspect and guard an activated image add-on's registered Sixel finalizer.
 *
 * @param addon - Activated image add-on instance.
 * @param options - Optional bounds and a bounded diagnostic sink.
 * @returns Whether the Sixel parser handler is guarded or incompatible.
 *
 * @example
 * const result = protectImages(addon);
 * if (result.status === 'unsupported') addon.dispose();
 */
export function protectImages(addon: DisposableAddon, options: SixelLoadOptions = {}): SixelProtectionResult {
  const limits = options.limits ?? DEFAULT_SIXEL_LIMITS;
  const report = options.report ?? reportSixelWarning;
  const registration = findSixelHandler(addon);
  if (registration.status === 'unsupported') {
    reportRegistryMismatch(addon, report);
    return registration;
  }

  installSixelFinalizerGuard(registration.handler, limits, report);
  return {status: 'guarded'};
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
  terminal: {loadAddon(addon: T): void},
  enabled: boolean,
  Images: SixelAddonConstructor<T>,
  options: SixelLoadOptions = {}
): SixelLoadResult {
  if (!enabled) return {status: 'disabled'};

  const limits = options.limits ?? DEFAULT_SIXEL_LIMITS;
  const images = new Images({pixelLimit: limits.pixels});
  terminal.loadAddon(images);

  const protection = protectImages(images, options);
  if (protection.status === 'unsupported') {
    images.dispose();
    return protection;
  }
  return {status: 'loaded'};
}
