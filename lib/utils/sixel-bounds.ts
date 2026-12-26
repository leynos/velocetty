/** @file Guard the xterm-addon-image 0.5 finalizer before cursor or canvas work. */

import {z} from 'zod';
const registry = z.object({_handlers: z.instanceof(Map)});
const finalizer = z.object({unhook: z.function()});

const axisLimit = 4096;
export const sixelPixelLimit = axisLimit * axisLimit;
type Decoder = {width: number; height: number; release: () => void};
type Handler = {_dec?: Decoder; unhook: (success: boolean) => boolean};

function validAxis(length: number): boolean {
  return Number.isInteger(length) && length > 0 && length <= axisLimit;
}

/** Example: guardSixel(handler) consumes an empty raster without moving the cursor. */
export function guardSixel(handler: Handler): void {
  const finish = handler.unhook.bind(handler);
  handler.unhook = (success) => {
    const decoder = handler._dec;
    if (!success || !decoder) return finish(success);
    if (validAxis(decoder.width) && validAxis(decoder.height)) return finish(true);
    decoder.release();
    return true;
  };
}

/** Example: protectImages(addon) immediately after synchronous terminal registration. */
export function protectImages(addon: {dispose: () => void}): void {
  // Version 0.5 registers the same handler object with the parser. The decoder
  // arrives asynchronously. Read it at finalization, never during activation.
  const parsed = registry.safeParse(addon);
  const sixel: unknown = parsed.data?._handlers.get('sixel');
  if (!finalizer.safeParse(sixel).success) {
    addon.dispose();
    return;
  }
  // SAFETY: The registered handler has a callable unhook. Keep the original
  // object identity so the parser sees the guard. Decoder fields are supplied
  // by xterm-addon-image 0.5 and covered by the live rendering probe.
  guardSixel(sixel as Handler);
}
