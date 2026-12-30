/** @file File, main-process barrier and timer adapters composed only by the E2E entry point. */
import {readFile} from 'node:fs/promises';
import {ipcMain, type IpcMainEvent} from 'electron';
import {E2E_COMPLETION_BARRIER_CHANNEL, createScenarioPress} from './e2e-shortcut-driver';
import type {ShortcutProbePorts} from './e2e-shortcut-probe';

/** Answers the round trip after main has handled the renderer's preceding commands. */
const complete = (event: IpcMainEvent) => {
  event.returnValue = true;
};

/** Creates dormant host ports; the guarded probe decides whether to arm them.
 * Example: startShortcutProbe({isLaneRunning, marker, requestFile, ports: createShortcutProbePorts()}).
 */
export const createShortcutProbePorts = (): ShortcutProbePorts => ({
  press: createScenarioPress(),
  readRequestFile: (file, signal) => readFile(file, {encoding: 'utf8', signal}),
  registerCompletionBarrier() {
    ipcMain.on(E2E_COMPLETION_BARRIER_CHANNEL, complete);
    return () => {
      ipcMain.removeListener(E2E_COMPLETION_BARRIER_CHANNEL, complete);
    };
  },
  schedulePoll(callback) {
    const timer = setTimeout(callback, 50);
    return () => clearTimeout(timer);
  }
});
