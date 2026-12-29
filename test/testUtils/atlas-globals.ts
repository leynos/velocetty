/** @file Replace the mounted probe during unit callbacks and restore the original descriptors. */
/** Example: call the returned cleanup in finally after installing a fake terminal. */
export function installAtlasGlobals(
  term: unknown,
  display: {devicePixelRatio?: number; requestAnimationFrame?: (fn: () => void) => void} = {}
) {
  const properties = {__baudProbe: {term}, ...display};
  const previous = Object.keys(properties).map((key) => ({
    key,
    descriptor: Object.getOwnPropertyDescriptor(globalThis, key)
  }));
  for (const [key, value] of Object.entries(properties))
    Object.defineProperty(globalThis, key, {value, configurable: true});
  return () => {
    for (const {key, descriptor} of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  };
}
