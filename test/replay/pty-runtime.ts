/**
 * @file Bind replay PTY operations to Electron's E2E waits at the composition edge.
 * The replay runner imports this adapter; `pty.ts` keeps the fixture schedule
 * and terminal preparation independent of Playwright's concrete wait helpers.
 */
import {waitForRendererReady} from '../e2e/electron-e2e-helpers';
import {waitForCondition} from '../testUtils/wait-for-condition';
import {createPtyCommands} from './pty';

/** Example: replayPtyCommands.prepare(page, home, null, io) uses the current E2E waits. */
export const replayPtyCommands = createPtyCommands({
  rendererReady: waitForRendererReady,
  condition: waitForCondition
});
