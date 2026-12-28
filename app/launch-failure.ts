/** @file Request a local terminal after a failed launch only when the window is empty. */
import type {BrowserWindow} from 'electron';

/** Example: notify the window and request a local session only for an empty window. */
export function reportLaunchFailure(rpc: Pick<BrowserWindow['rpc'], 'emit'>, empty: boolean) {
  if (empty) rpc.emit('termgroup add req', {});
  rpc.emit('add notification', {text: 'Unable to start OpenSSH.', url: '', dismissable: true});
}
