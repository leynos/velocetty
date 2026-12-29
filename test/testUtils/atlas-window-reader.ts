/**
 * @file Script mounted atlas reads and restoration state for unit tests.
 * The reader records observations while atlas-window-page.ts controls pane transitions.
 */
import type {AtlasReader} from '../replay/atlas-queries';
import type {AtlasWindowOptions, AtlasWindowReference} from './atlas-window-types';

export function atlasWindowReader(
  events: unknown[],
  options: AtlasWindowOptions,
  reference: AtlasWindowReference
): AtlasReader {
  let returned = false;
  let active: Required<NonNullable<AtlasWindowOptions['restored']>> = {
    image: 'original',
    renderer: 'webgl',
    contexts: 1
  };
  return {
    state: async () => reference,
    image: async (inactive) => {
      if (inactive) {
        events.push('capture');
        return Buffer.from('fallback');
      }
      if (returned) active = {...active, ...options.restored};
      events.push(returned ? 'restored' : 'before');
      returned = true;
      return Buffer.from(active.image);
    },
    renderer: async (inactive) => (inactive ? 'canvas' : active.renderer),
    contexts: async () => active.contexts
  };
}
