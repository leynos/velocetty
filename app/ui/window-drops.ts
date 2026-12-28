/**
 * @file Register navigation and window-open handlers for the terminal window.
 * Only validated text crosses the renderer RPC boundary. The active session
 * selects the shell and performs quoting when it receives the input back.
 */
import type {RendererEvents} from '@shared/types/common';
import {droppedInput} from '../utils/dropped-url';

export type DropWindow = {
  on(event: 'will-navigate', listener: (event: {preventDefault(): void}, url: string) => void): void;
  setWindowOpenHandler(handler: (details: {url: string}) => {action: 'allow' | 'deny'}): void;
};

type DropRpc = {
  emit(event: 'session data send', input: RendererEvents['session data send']): void;
};

// Classify rejected web opens even when URL parsing failed or would strip tabs.
const webScheme = (url: string) => /^https?:/i.test(url.replaceAll(/[\p{Cc}\p{Zl}\p{Zp}]/gu, '').trimStart());

/** Example: registerWindowDrops(window.webContents, rpc, process.platform) keeps drops inside the session. */
export function registerWindowDrops(contents: DropWindow, rpc: DropRpc, platform: NodeJS.Platform) {
  const send = (data: string) => rpc.emit('session data send', {uid: null, data, escaped: true});
  contents.on('will-navigate', (event, url) => {
    // The terminal owns this view. Even an unsupported navigation must not replace it.
    event.preventDefault();
    const input = droppedInput(url, platform);
    if (input.ok) send(input.data);
  });
  contents.setWindowOpenHandler(({url}) => {
    const input = droppedInput(url, platform);
    if (!input.ok) return {action: webScheme(url) ? 'deny' : 'allow'};
    send(input.data);
    return {action: 'deny'};
  });
}
