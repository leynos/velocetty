/**
 * @file Keep the calibrated baseline and pinned fixture at the replay boundary.
 * `visible-ports.ts` imports these references when it composes the concrete
 * visible-pass adapters, keeping expected data separate from capture logic.
 */
import original from './baseline.json';
import webglPictures from './pictures-6.0.json';
import domPictures from './pictures-dom.json';

type Frame = Readonly<{id: string; picture: string; hiddenCursorPicture?: string}>;

/**
 * Pair each 5.3 cell hash with its 6.0 cursor images.
 * Example: composeBaseline(pictures) preserves the original frame order.
 * @throws {Error} When a frame from the cell baseline has no matching picture.
 */
export function composeBaseline(frames: readonly Frame[], label = '6.0') {
  return original.map(({id, signature}) => {
    const current = frames.find((frame) => frame.id === id);
    if (!current) throw new Error(`Missing ${label} screenshot for ${id}`);
    const reference = {id, signature: {cells: signature.cells, picture: current.picture}};
    if (!current.hiddenCursorPicture) return reference;
    return {...reference, hiddenCursorPicture: current.hiddenCursorPicture};
  });
}

/** Example: baselineFor('dom') pairs the original cells with DOM cursor images. */
export function baselineFor(renderer: 'dom' | 'webgl') {
  return composeBaseline(renderer === 'dom' ? domPictures : webglPictures, renderer);
}

/** Fail at import if a bundled WebGL picture is missing. */
export const baseline = baselineFor('webgl');
export {default as fixture} from './fixtures/synthetic-v1/manifest.json';
