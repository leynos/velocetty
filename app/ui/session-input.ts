/** @file Route renderer data events to the selected session and record only actual writes. */
import type {MainEvents} from '@shared/types/common';
import {lookupForeground, type DropSession, type ForegroundPorts} from '../utils/foreground-shell';
import {literalResult, quoteExecutable, type Report} from '../utils/shell-quoting';

type InputPorts = ForegroundPorts & {report: Report};

/** Example: insertDroppedPath(session, "two words", ports) inserts one argument without a newline. */
export function insertDroppedPath(
  session: DropSession,
  value: string,
  ports: InputPorts,
  mode: 'insert' | 'executable' = 'insert'
): boolean {
  const result = lookupForeground(session, ports);
  if (!result.ok) {
    ports.report(result.reason, 'unknown');
    return false;
  }
  const quote = mode === 'executable' ? quoteExecutable : literalResult;
  const literal = quote(value, result.shell);
  if (literal.kind === 'refused') {
    ports.report(literal.reason, literal.shell);
    return false;
  }
  // Keep submission in the same write so a refusal cannot submit a previous command.
  session.write(mode === 'executable' ? `${literal.text}\n` : literal.text);
  return true;
}

export type SessionInputPorts = InputPorts & {
  sessions: ReadonlyMap<string, DropSession>;
  now: () => number;
  record: (uid: string, elapsed: number) => void;
};

/** Example: rpc.on('data', createSessionInputHandler(ports)) records latency only for writes. */
export function createSessionInputHandler({sessions, now, record, ...ports}: SessionInputPorts) {
  return ({uid, data, escaped, inputSentAtMs}: MainEvents['data']) => {
    if (!uid) return;
    const session = sessions.get(uid);
    if (!session) return;
    const writeTimestampMs = now();
    if (escaped) {
      if (!insertDroppedPath(session, data, ports, escaped === 'executable' ? escaped : 'insert')) return;
    } else {
      session.write(data);
    }
    if (inputSentAtMs !== undefined) record(uid, writeTimestampMs - inputSentAtMs);
  };
}
