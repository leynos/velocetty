/**
 * @file Keep the calibrated baseline and pinned fixture at the replay boundary.
 * `visible-ports.ts` imports these references when it composes the concrete
 * visible-pass adapters, keeping expected data separate from capture logic.
 */
import original from './baseline.json';
import pictures from './pictures-5.5.json';

type Frame = Readonly<{id: string; picture: string; hiddenCursorPicture?: string}>;

/** Example: composeBaseline(pictures) pairs each 5.3 cell hash with the matching 5.5 cursor images. */
export function composeBaseline(frames: readonly Frame[], label = '5.5') {
  return original.map(({id, signature}) => {
    const current = frames.find((frame) => frame.id === id);
    if (!current) throw new Error(`Missing ${label} screenshot for ${id}`);
    const reference = {id, signature: {cells: signature.cells, picture: current.picture}};
    if (!current.hiddenCursorPicture) return reference;
    return {...reference, hiddenCursorPicture: current.hiddenCursorPicture};
  });
}

export const baseline = composeBaseline(pictures);
export {default as fixture} from './fixtures/synthetic-v1/manifest.json';
