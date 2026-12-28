/** @file Separate directory launch options from terminal file insertion. */

import type {RendererEvents, SessionId} from '@shared/types/common';

type SessionListener = <K extends 'session data' | 'session exit'>(
  event: K,
  listener: (payload: RendererEvents[K]) => void
) => void;

type PathPorts = {
  start: (cwd?: string) => void;
  queueFile: (path: string) => void;
};

/** Example: openPath('/a b', true, ports) requests a session rooted at /a b without a write. */
export function openPath(path: string, directory: boolean, ports: PathPorts): void {
  if (directory) {
    ports.start(path);
    return;
  }
  if (/[\p{Cc}\p{Zl}\p{Zp}]/u.test(path)) return;
  ports.queueFile(path);
  ports.start();
}

/** Example: fileInput("a b", false) delegates literal quoting to the receiving session. */
export function fileInput(data: string, executable: boolean) {
  return {data, escaped: executable ? 'executable' : true} as const;
}

/**
 * Wait for output from the new shell, ignoring traffic from other panes.
 * Example: afterSessionOutput(transport, uid, send) cancels on an early exit.
 */
export function afterSessionOutput(
  events: {on: SessionListener; off: SessionListener},
  uid: SessionId,
  send: () => void
) {
  function detach() {
    events.off('session data', onData);
    events.off('session exit', onExit);
  }
  function onData(payload: string) {
    if (payload.slice(0, 36) !== uid) return;
    detach();
    send();
  }
  function onExit(exit: {uid: SessionId}) {
    if (exit.uid === uid) detach();
  }
  events.on('session data', onData);
  events.on('session exit', onExit);
}
