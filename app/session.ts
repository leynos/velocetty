/** @file Owns the main-process lifecycle for one terminal PTY session.
 *
 * Session creates the PTY, batches its output, handles startup fallback shells,
 * and delivers exit after the final batch is flushed.
 */
import {EventEmitter} from 'node:events';
import {createRequire} from 'node:module';
import path from 'node:path';

import {app} from 'electron';
import defaultShell from 'default-shell';
import osLocale from 'os-locale';
import shellEnv from 'shell-env';
import type {IPty, IWindowsPtyForkOptions, spawn as npSpawn} from 'node-pty';

import * as config from './config';
import {cliScriptPath} from './config/paths';
import {productName, version} from './package.json';
import {getDecoratedEnv} from './plugins';
import DataBatcher from './session-data-batcher';
import {isString} from './utils/runtime-guards';
import {createSessionEnvironment} from './session-environment';
import {resolveSessionExit} from './session-exit';
import {formatSessionExitMessage} from './session-exit-message';

const createNodePtyError = () =>
  new Error(
    '`node-pty` failed to load. Typically this means that it was built incorrectly. Please check the `readme.md` to more info.'
  );

let spawn: typeof npSpawn;
try {
  spawn = createRequire(path.resolve(app.getAppPath(), 'session.js'))('node-pty').spawn;
} catch {
  throw createNodePtyError();
}

const useConpty = config.getConfig().useConpty;

export type SessionRuntimePorts = {
  spawn: typeof npSpawn;
  now(): number;
  environment(profile: string, shell: string): NodeJS.ProcessEnv;
  warn(message: string): void;
  defaultShell: string;
  useConpty?: boolean;
};

const readSessionEnvironment = ({profile, shell}: {profile: string; shell: string}) =>
  createSessionEnvironment(profile, shell, {
    sourceEnv: process.env,
    readShellEnv: (resolvedShell) => shellEnv.sync(resolvedShell),
    readLocale: () => osLocale.sync(),
    readProfileEnv: (name) => config.getProfileConfig(name).env,
    decorateEnv: getDecoratedEnv,
    cliDirectory: path.dirname(cliScriptPath),
    productName,
    version
  });

const sessionRuntime: SessionRuntimePorts = {
  spawn: (...args) => spawn(...args),
  now: () => Date.now(),
  environment: (profile, shell) => readSessionEnvironment({profile, shell}),
  warn: (message) => console.warn(message),
  defaultShell,
  useConpty
};

interface SessionOptions {
  uid: string;
  rows?: number;
  cols?: number;
  cwd?: string;
  shell?: string;
  shellArgs?: string[];
  profile: string;
}
type PtyExitOptions = Pick<SessionOptions, 'uid' | 'rows' | 'cols' | 'cwd' | 'profile'> & {
  shell: string;
  shellArgs: string[];
};
// eslint-disable-next-line unicorn/prefer-event-target -- `decorateSessionClass` plugins receive the EventEmitter-compatible session API.
export default class Session extends EventEmitter {
  pty: IPty | null;
  batcher: DataBatcher | null;
  shell: string | null;
  ended: boolean;
  initTimestamp: number;
  profile!: string;
  // Keep the session exit signal behind any finish that can re-enter via data listeners.
  private readonly pendingOutput: Array<string | (() => void)> = [];
  private batcherFinishDepth = 0;
  private exitPending = false;
  constructor(
    options: SessionOptions,
    private readonly runtime: SessionRuntimePorts = sessionRuntime
  ) {
    super();
    this.pty = null;
    this.batcher = null;
    this.shell = null;
    this.ended = false;
    this.initTimestamp = this.runtime.now();
    this.init(options);
  }

  init({uid, rows, cols, cwd, shell: _shell, shellArgs: _shellArgs, profile}: SessionOptions) {
    // Flushing a failed shell can close the session before fallback starts.
    if (this.ended) return;
    this.profile = profile;
    const shell = _shell || this.runtime.defaultShell;
    const shellArgs = _shellArgs || ['--login'];
    const options: IWindowsPtyForkOptions = {
      cols,
      rows,
      cwd,
      env: this.runtime.environment(profile, shell)
    };

    // if config do not set the useConpty, it will be judged by the node-pty
    if (this.runtime.useConpty !== undefined) {
      options.useConpty = this.runtime.useConpty;
    }

    this.pty = this.spawnPty(shell, shellArgs, options);

    const batcher = new DataBatcher(uid, (data) => this.deliverFrame(data));
    this.batcher = batcher;
    this.pty.onData((chunk) => {
      if (this.ended) {
        return;
      }
      batcher.write(chunk);
    });

    this.pty.onExit((event) => {
      if (this.batcher !== batcher || batcher.finished) return;
      this.handlePtyExit(event, {uid, rows, cols, cwd, shell, shellArgs, profile});
    });

    this.shell = shell;
    this.emit('pty ready');
  }

  private spawnPty(shell: string, shellArgs: string[], options: IWindowsPtyForkOptions): IPty {
    try {
      return this.runtime.spawn(shell, shellArgs, options);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw /is not a function/.test(message) ? createNodePtyError() : error;
    }
  }

  private handlePtyExit(event: {exitCode: number}, options: PtyExitOptions) {
    if (this.ended) return;

    const outcome = resolveSessionExit(event.exitCode, this.runtime.now() - this.initTimestamp, options, {
      shell: this.runtime.defaultShell,
      shellArgs: ['--login']
    });
    if (outcome.kind === 'finished') {
      this.finishPtyOutput();
      return;
    }

    const message = formatSessionExitMessage(outcome, options);
    this.runtime.warn(message);
    this.finishBatcher(this.batcher, message.replaceAll('\n', '\r\n'));
    if (outcome.kind === 'fallback') {
      this.init({...options, shell: outcome.shell, shellArgs: outcome.shellArgs});
    }
  }

  /** Order restore barriers after already queued frames. Example: session.afterOutputDelivery(emitBarrier). */
  afterOutputDelivery(ready: () => void) {
    if (this.pendingOutput.length > 0) this.pendingOutput.push(ready);
    else ready();
  }

  private deliverFrame(data: string) {
    // Keep the current frame in the queue until every listener has seen it.
    // Array iteration includes frames appended synchronously by a listener.
    this.pendingOutput.push(data);
    if (this.pendingOutput.length > 1) return;
    try {
      for (const entry of this.pendingOutput) {
        if (isString(entry)) this.emit('data', entry);
        else entry();
      }
    } finally {
      this.pendingOutput.length = 0;
      this.emitExitIfReady();
    }
  }

  private emitExitIfReady() {
    if (!this.exitPending) return;
    if (this.pendingOutput.length > 0 || this.batcherFinishDepth > 0) return;
    this.exitPending = false;
    this.emit('exit');
  }

  private finishBatcher(batcher: DataBatcher | null, message = '') {
    if (!batcher) return;
    this.batcherFinishDepth++;
    try {
      batcher.finish(message);
    } finally {
      this.batcherFinishDepth--;
      this.emitExitIfReady();
    }
  }

  private finishPtyOutput() {
    this.ended = true;
    this.finishBatcher(this.batcher);
    this.exitPending = true;
    this.emitExitIfReady();
  }

  exit() {
    this.destroy();
  }

  write(data: string) {
    if (this.pty) {
      this.pty.write(data);
    } else {
      console.warn('Warning: Attempted to write to a session with no pty');
    }
  }

  resize({cols, rows}: {cols: number; rows: number}) {
    if (this.pty) {
      try {
        this.pty.resize(cols, rows);
      } catch (error) {
        console.error(error instanceof Error ? error.stack : error);
      }
    } else {
      console.warn('Warning: Attempted to resize a session with no pty');
    }
  }

  destroy() {
    if (this.ended) return;
    this.ended = true;
    this.finishBatcher(this.batcher);
    if (this.pty) {
      try {
        this.pty.kill();
      } catch (error) {
        console.error('exit error', error instanceof Error ? error.stack : error);
      }
    } else {
      console.warn('Warning: Attempted to destroy a session with no pty');
    }
    this.exitPending = true;
    this.emitExitIfReady();
  }
}
