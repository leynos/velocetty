/**
 * @file Bind renderer command channels to the application dispatcher.
 *
 * `bindRendererCommands` listens on each window's RPC `command` channel and
 * forwards requests through `CommandDispatcher` from `app/commands.ts`. It
 * preserves the focused window for ordinary commands and the original
 * requester for config-editor result delivery.
 */
import type {BrowserWindow} from 'electron';
import type {CommandDispatcher} from '../commands';
import {asCommandId} from '../utils/shared-ids';

/** Example: an editor request from window A still reports to A after B takes focus. */
const rendererCommand =
  (requester: BrowserWindow, focused: () => BrowserWindow | null, dispatch: CommandDispatcher) => (command: string) => {
    dispatch(asCommandId(command), focused() ?? undefined, requester);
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
