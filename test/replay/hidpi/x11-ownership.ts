/** @file Verify whether an X11 native handle belongs to the measured Electron process. */
export type Lookup = (id: number) => Promise<string>;
export type Ownership = {kind: 'owned' | 'foreign'} | {kind: 'unavailable'; cause: unknown};

/** Example: a failed xprop lookup cannot prove that the application uses Wayland. */
export async function xOwnership(
  id: number | null | undefined,
  pid: number,
  lookup: Lookup,
  missingCause?: unknown
): Promise<Ownership> {
  // Only an explicit null handle or X11's zero ID proves there is no X window.
  if (id === null || id === 0) return {kind: 'foreign'};
  if (id === undefined) {
    return {kind: 'unavailable', cause: missingCause ?? new Error('Native window handle is missing')};
  }
  try {
    const result = await lookup(id);
    const owner = /^_NET_WM_PID\(CARDINAL\) = (\d+)$/.exec(result.trim());
    if (!owner) throw new Error('Missing X11 owner property');
    return {kind: Number(owner[1]) === pid ? 'owned' : 'foreign'};
  } catch (error) {
    return {kind: 'unavailable', cause: error};
  }
}
