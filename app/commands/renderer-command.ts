/** @file Route editor results to their requester while preserving focus-based commands. */
import type {BrowserWindow} from 'electron';
import type {CommandDispatcher} from '../commands';
import {asCommandId} from '../utils/shared-ids';

/** Example: an editor request from window A still reports to A after B takes focus. */
export const rendererCommand =
  (requester: BrowserWindow, focused: () => BrowserWindow | null, dispatch: CommandDispatcher) => (command: string) => {
    const target = command === 'window:openConfigFile' ? requester : focused();
    dispatch(asCommandId(command), target ?? undefined);
  };
