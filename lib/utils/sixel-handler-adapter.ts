/**
 * @file Inspect and guard the private xterm-addon-image 0.5 Sixel finalizer.
 *
 * `lib/utils/sixel-bounds.ts` composes these adapter commands when the real
 * terminal loads image support. Keep registry and decoder details here.
 */

import {evaluateSixelRaster, type SixelLimits} from './sixel-raster-policy';
import {diagnosticDimension, SixelMetrics} from './sixel-metrics';
import {z} from 'zod';

type SixelDecoder = Readonly<{
  width: number;
  height: number;
  release: () => void;
}>;

type SixelHandler = {
  _aborted?: boolean;
  _dec?: SixelDecoder;
  unhook: (success: boolean) => boolean;
};
type SixelAddonOwner = {dispose: () => void};

const registrySchema = z.object({_handlers: z.instanceof(Map)});
const handlerSchema = z.object({unhook: z.function()});

export type SixelDiagnostic =
  | Readonly<{category: 'registry-contract-mismatch'}>
  | Readonly<{
      category: 'empty-or-oversized-raster';
      axisLimit: number;
      width: number | null;
      height: number | null;
      widthRejected: boolean;
      heightRejected: boolean;
      pixelBudgetRejected: boolean;
    }>;

export type SixelDiagnosticReporter = (diagnostic: SixelDiagnostic) => void;

export type SixelRegistryResult =
  | Readonly<{status: 'registered'; handler: SixelHandler}>
  | Readonly<{status: 'unsupported'; reason: 'registry-contract-mismatch'}>;

export type GuardInstallationResult = Readonly<{status: 'installed'}> | Readonly<{status: 'already-installed'}>;

/** Example: share a state only between guard operations on the same terminal. */
export const createGuardState = () => ({
  metrics: new SixelMetrics(),
  warnedRegistries: new WeakSet<object>(),
  warnedHandlers: new WeakSet<object>(),
  guardedHandlers: new WeakSet<object>()
});
export type GuardState = ReturnType<typeof createGuardState>;

/** Query the add-on's parser registry without leaking its private shape. */
export function findSixelHandler(addon: unknown): SixelRegistryResult {
  const registry = registrySchema.safeParse(addon);
  if (!registry.success) {
    return {status: 'unsupported', reason: 'registry-contract-mismatch'};
  }

  const candidate: unknown = registry.data._handlers.get('sixel');
  const handler = handlerSchema.safeParse(candidate);
  if (!handler.success) {
    return {status: 'unsupported', reason: 'registry-contract-mismatch'};
  }

  // SAFETY: `handlerSchema` confirmed the original registry object has a
  // callable finalizer. Keep that original identity because the parser holds it.
  return {status: 'registered', handler: candidate as SixelHandler};
}

/** Install the guarded command on the exact handler object registered with xterm. */
export function installSixelFinalizerGuard(
  handler: SixelHandler,
  limits: SixelLimits,
  report: SixelDiagnosticReporter,
  {guardedHandlers, warnedHandlers, metrics}: GuardState
): GuardInstallationResult {
  if (guardedHandlers.has(handler)) return {status: 'already-installed'};

  const originalUnhook = handler.unhook.bind(handler);
  guardedHandlers.add(handler);
  handler.unhook = (success) => {
    // xterm-addon-image 0.5 releases the decoder when it has already aborted.
    if (handler._aborted) return true;
    const decoder = handler._dec;
    if (!success || !decoder) return originalUnhook(success);

    const decision = evaluateSixelRaster(decoder.width, decoder.height, limits);
    if (decision.status === 'accepted') return originalUnhook(true);

    const suppressed = warnedHandlers.has(handler);
    metrics.recordRejection(decision, suppressed);
    if (!suppressed) {
      warnedHandlers.add(handler);
      report({
        category: 'empty-or-oversized-raster',
        axisLimit: limits.axis,
        width: diagnosticDimension(decoder.width),
        height: diagnosticDimension(decoder.height),
        widthRejected: decision.widthRejected,
        heightRejected: decision.heightRejected,
        pixelBudgetRejected: decision.pixelBudgetRejected
      });
    }
    decoder.release();
    return true;
  };

  return {status: 'installed'};
}

/** Emit one bounded registry warning for each incompatible add-on instance. */
export function reportRegistryMismatch(
  addon: SixelAddonOwner,
  report: SixelDiagnosticReporter,
  {warnedRegistries, metrics}: GuardState
): void {
  if (warnedRegistries.has(addon)) return;
  warnedRegistries.add(addon);
  metrics.recordDisabledHandler();
  report({category: 'registry-contract-mismatch'});
}
