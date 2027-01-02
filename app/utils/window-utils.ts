/** @file Validates screen positions used while opening application windows. */
import electron from 'electron';

/**
 * Reads both coordinates returned by Electron's window-position API.
 *
 * @example
 * requireWindowPosition([100, 200]); // [100, 200]
 */
export function requireWindowPosition(position: readonly number[]): [number, number] {
  const x = position.at(0);
  const y = position.at(1);
  if (x === undefined || y === undefined) throw new Error('Focused window returned an invalid position.');
  return [x, y];
}

export function positionIsValid(position: [number, number]) {
  const displays = electron.screen.getAllDisplays();
  const [x, y] = position;

  return displays.some(({workArea}) => {
    return x >= workArea.x && x <= workArea.x + workArea.width && y >= workArea.y && y <= workArea.y + workArea.height;
  });
}
