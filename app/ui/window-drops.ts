/**
 * @file Register navigation and window-open handlers for the terminal window.
 * Only validated text crosses the renderer RPC boundary. The active session
 * selects the shell and performs quoting when it receives the input back.
 * Refused input reaches the warning port only as fixed diagnostic fields.
 */
import type {RendererEvents} from '@shared/types/common';
import {droppedInput, type Refusal} from '../utils/dropped-url';

export type DropWindow = {
  on(event: 'will-navigate', listener: (event: {preventDefault(): void}, url: string) => void): void;
  setWindowOpenHandler(handler: (details: {url: string}) => {action: 'allow' | 'deny'}): void;
};

type DropRpc = {
  emit(event: 'session data send', input: RendererEvents['session data send']): void;
};

type DropWarning = Readonly<{
  operation: 'dropped-link';
  handler: 'will-navigate';
  category: Refusal;
}>;

type NavigationPolicy = Readonly<{
  platform: NodeJS.Platform;
  warn: (warning: DropWarning) => void;
  denyPopup: (request: {url: string}) => {action: 'deny'};
}>;

/** Example: registerWindowDrops(window.webContents, rpc, policy) binds both routes once. */
export function registerWindowDrops(contents: DropWindow, rpc: DropRpc, policy: NavigationPolicy) {
  const {platform, warn, denyPopup} = policy;
  const send = (data: string) => rpc.emit('session data send', {uid: null, data, escaped: true});
  contents.on('will-navigate', (event, url) => {
    // The terminal owns this view. Even an unsupported navigation must not replace it.
    event.preventDefault();
    const input = droppedInput(url, platform);
    if (input.ok) send(input.data);
    else warn({operation: 'dropped-link', handler: 'will-navigate', category: input.reason});
  });
  // A renderer popup is never evidence of a drag gesture.
  contents.setWindowOpenHandler(denyPopup);
}
