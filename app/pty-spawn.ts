/** @file Resolve the native PTY from the application's dependency tree. */
import {createRequire} from 'node:module';
import path from 'node:path';
import type {spawn} from 'node-pty';

/** Example: loadPtySpawn(app.getAppPath()) resolves the packaged PTY binding. */
export function loadPtySpawn(appDirectory: string): typeof spawn {
  return createRequire(path.resolve(appDirectory, 'session.js'))('node-pty').spawn;
}
