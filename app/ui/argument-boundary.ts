/** @file Track simple argument boundaries without retaining terminal input. */
import type {DropSession} from '../utils/foreground-shell';

type Position = 'start' | 'word' | 'uncertain';

/**
 * Recognize a conservative subset of newly typed commands, never shell syntax.
 * For example, typing "cat " permits a drop, but editing history invalidates
 * that inference even if the next character is a space.
 */
export function afterInput(previous: Position, input: string): Position {
  if (input === '\x03') return 'start';
  if (previous === 'uncertain') return 'uncertain';
  if (input === '\r') return 'start';
  if (!input) return previous;
  if (/[^a-zA-Z0-9_./: -]/u.test(input)) return 'uncertain';
  return input.endsWith(' ') ? 'start' : 'word';
}

/** Example: a successful drop consumes the boundary until the next separator. */
export function createArgumentBoundaries() {
  const positions = new WeakMap<DropSession, Position>();
  const position = (session: DropSession) => positions.get(session) ?? 'start';
  return {
    canInsert: (session: DropSession) => position(session) === 'start',
    inserted(session: DropSession) {
      positions.set(session, 'word');
    },
    typed(session: DropSession, data: string) {
      positions.set(session, afterInput(position(session), data));
    }
  };
}
