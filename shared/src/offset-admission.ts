/** @file Admit exact PTY source offsets at the JavaScript number boundary. */
import {admitCompletion} from './offset-policy';

/** Example: isOutputByteOffset(12) accepts an integer byte prefix. */
export const isOutputByteOffset = <T>(value: T): value is T & number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

/** Example: acceptsCompletion(3, 5, 6) refuses an unreceived byte. */
export function acceptsCompletion(previous: number, received: number, proposed: number): boolean {
  return isOutputByteOffset(proposed) && admitCompletion(previous, received, proposed) === proposed;
}
