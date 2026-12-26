/**
 * @file Keep the calibrated baseline and pinned fixture at the replay boundary.
 * `visible-ports.ts` imports these references when it composes the concrete
 * visible-pass adapters, keeping expected data separate from capture logic.
 */
import original from './baseline.json';
import pictures from './pictures-5.5.json';

// Preserve the 5.3 cell signatures, but never accept a 5.3 cursor image on 5.5.
export const baseline = original.map(({id, signature}) => {
  const current = pictures.find((frame) => frame.id === id);
  if (!current) throw new Error(`Missing 5.5 screenshot for ${id}`);
  const reference = {id, signature: {cells: signature.cells, picture: current.picture}};
  if (!current.hiddenCursorPicture) return reference;
  return {...reference, hiddenCursorPicture: current.hiddenCursorPicture};
});
export {default as fixture} from './fixtures/synthetic-v1/manifest.json';
