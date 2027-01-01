/** @file Admit exact PTY source offsets at the JavaScript number boundary. */
import {admitCompletion, isSafeOffset} from './offset-policy';

/** Example: isOutputByteOffset(12) accepts an integer byte prefix. */
export const isOutputByteOffset = <T>(value: T): value is T & number =>
  typeof value === 'number' && isSafeOffset(value);

/** Example: acceptsCompletion(3, 5, 6) refuses an unreceived byte. */
export function acceptsCompletion(previous: number, received: number, proposed: number): boolean {
  return isOutputByteOffset(proposed) && admitCompletion(previous, received, proposed) === proposed;
}

/** Example: acceptsInitialOffsets(5, 3) accepts a completed prefix of three received bytes. */
export function acceptsInitialOffsets(received: number, completed: number): boolean {
  return isOutputByteOffset(received) && acceptsCompletion(0, received, completed);
}
