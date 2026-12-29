/** @file Route editor results to their requester while preserving focus-based commands. */
import type {BrowserWindow} from 'electron';
import type {CommandDispatcher} from '../commands';
import {asCommandId} from '../utils/shared-ids';

/** Example: an editor request from window A still reports to A after B takes focus. */
const rendererCommand =
  (requester: BrowserWindow, focused: () => BrowserWindow | null, dispatch: CommandDispatcher) => (command: string) => {
    const target = command === 'window:openConfigFile' ? requester : focused();
    dispatch(asCommandId(command), target ?? undefined);
  };

type CommandSource = {on(event: 'command', handler: (command: string) => void): void};

/** Bind a window's command channel once. Example: bindRendererCommands(rpc, window, focusedWindow, dispatch). */
export function bindRendererCommands(
  rpc: CommandSource,
  requester: BrowserWindow,
  focused: () => BrowserWindow | null,
  dispatch: CommandDispatcher
) {
  rpc.on('command', rendererCommand(requester, focused, dispatch));
}
