/**
 * @file Deliver a queued file to the session created by its own open action.
 * fileInput requests quoting by app/ui/session-input.ts. afterSessionOutput
 * watches renderer data and exit events for that session only. Other panes,
 * including concurrently opened files, cannot trigger or cancel the write.
 */
import type {Session, SessionId} from '@shared/types/common';
import type {RendererCommandTransport} from '@shared/types/transport';
import type {FileKind} from './open-path';
import {splitSessionOutput} from '../transport/session-output';

type Events = Pick<RendererCommandTransport, 'on' | 'off'>;

/** Example: fileInput("a b", "regular-file") requests insertion without submitting. */
export function fileInput(data: string, kind: FileKind) {
  return {data, escaped: kind === 'executable-file' ? 'executable' : true} as const;
}

/** Example: afterSessionOutput(events, uid, send, cancel) cancels on an early exit. */
export function afterSessionOutput(events: Events, uid: SessionId, send: () => void, cancel: () => void) {
  function detach() {
    events.off('session data', onData);
    events.off('session exit', onExit);
  }
  function onData(payload: string) {
    const frame = splitSessionOutput(payload);
    if (frame.uid !== uid || !frame.content) return;
    detach();
    send();
  }
  function onExit(exit: {uid: SessionId}) {
    if (exit.uid !== uid) return;
    detach();
    cancel();
  }
  events.on('session data', onData);
  events.on('session exit', onExit);
}

/** Example: queueFile(events, requestId, send, cancel) ignores unrelated session additions. */
export function queueFile(events: Events, requestId: string, send: (uid: SessionId) => void, cancel: () => void) {
  function added(session: Session) {
    if (session.requestId !== requestId) return;
    events.off('session add', added);
    afterSessionOutput(events, session.uid, () => send(session.uid), cancel);
  }
  events.on('session add', added);
}
