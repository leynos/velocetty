/** @file Retain bounded Wayland protocol evidence from Electron's stderr stream. */
import type {Readable} from 'node:stream';

type Evidence = {attached: boolean; scales: Set<number>; protocols: Set<string>};

/** Example: retainProtocol records the integer in wl_output@2.scale(2), never a window title. */
export function retainProtocol(result: Evidence, line: string) {
  if (/wl_surface[@#]\d+\.attach\(wl_buffer/.test(line)) result.attached = true;
  const scale = /(?:wl_output[@#]\d+\.scale|wl_surface[@#]\d+\.set_buffer_scale)\((\d+)\)/.exec(line);
  if (scale) result.scales.add(Number(scale[1]));
  const protocol = /"(wl_output|wl_compositor|wp_fractional_scale_manager_v1|wp_viewporter|xdg_wm_base)", (\d+)/.exec(
    line
  );
  if (protocol) result.protocols.add(`${protocol[1]} v${protocol[2]}`);
}

/** Example: subscribe to Electron stderr before the first window and dispose after capture. */
export function observeWayland(stream: Readable | null) {
  const result = {attached: false, scales: new Set<number>(), protocols: new Set<string>()};
  let tail = '';
  const onChunk = (chunk: Buffer) => {
    const lines = (tail + chunk.toString()).split('\n');
    tail = lines.pop() ?? '';
    for (const line of lines) retainProtocol(result, line);
    if (tail.length > 1024) {
      // Parse before trimming so a long line cannot lose evidence at a chunk boundary.
      retainProtocol(result, tail);
      tail = tail.slice(-1024);
    }
  };
  stream?.on('data', onChunk);
  return {
    read: () => ({attached: result.attached, scales: [...result.scales], protocols: [...result.protocols]}),
    dispose: () => {
      stream?.off('data', onChunk);
    }
  };
}
