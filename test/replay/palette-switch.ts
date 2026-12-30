/**
 * @file Switch the active pane and verify renderer ownership for the palette probe.
 * The caller supplies the browser actions and monotonic timer so tests can advance time without sleeping.
 */
import type {Probe} from './launch';
import type {Frame} from './palette-policy';

export type PaletteTimer = Readonly<{now: () => number; wait: (milliseconds: number) => Promise<void>}>;
type PanePorts = PaletteTimer &
  Readonly<{
    hide: (mode: 'hidden' | 'over-pool') => Promise<() => Promise<void>>;
    renderer: () => Promise<Probe['actual']>;
    recordOther: () => Promise<Frame>;
  }>;

async function awaitRenderer(ports: PanePorts, expected: Probe['actual'], timeout: number, message: string) {
  const deadline = ports.now() + timeout;
  while (ports.now() < deadline) {
    const actual = await ports.renderer();
    if (ports.now() >= deadline) break;
    if (actual === expected) return;
    await ports.wait(25);
  }
  throw new Error(message);
}

/** Example: WebGL must move to a split and then return before the first restore sample. */
export async function switchAndRecordSibling(ports: PanePorts, actual: Probe['actual']) {
  const restore = await ports.hide(actual === 'webgl' ? 'over-pool' : 'hidden');
  if (actual === 'webgl') await awaitRenderer(ports, actual, 15_000, 'New split did not take WebGL');
  const other = await ports.recordOther();
  return {
    other,
    restore: async () => {
      await restore();
      await awaitRenderer(ports, actual, 20_000, 'Renderer did not return');
    }
  };
}
