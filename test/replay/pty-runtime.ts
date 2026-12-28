/** @file Bind replay PTY operations to Electron's E2E waits at the composition edge. */
import {waitForRendererReady} from '../e2e/electron-e2e-helpers';
import {waitForCondition} from '../e2e/terminal-restore-probe';
import {createPtyCommands} from './pty';

/** Example: replayPtyCommands.prepare(page, home, null, io) uses the current E2E waits. */
export const replayPtyCommands = createPtyCommands({
  rendererReady: waitForRendererReady,
  condition: waitForCondition
});
