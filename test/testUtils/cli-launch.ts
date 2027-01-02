/** @file Isolate CLI launches with controllable child exit and signal events. */
import {EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';
import {createLaunchParser} from '../../cli/commands';
import type {LaunchInputs} from '../../cli/launch-policy';
import {main as composeMain, type Invocation} from '../../cli/main';
import {commandFixture} from './cli-commands';
import type {LaunchPorts} from '../../cli/launch';

export const paths = ['/Users/a b', '/tmp/a,b', '/tmp/it\'s "quoted"', '/tmp/$name & notes'];
export const environment = {HYPER_CLI: '1'};

export const launchInputs = (overrides: Partial<LaunchInputs> = {}): LaunchInputs => ({
  cwd: '/launch-root',
  env: environment,
  inspect: () => 'present',
  ...overrides
});

export function childProcessDouble() {
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  let wasUnreferenced = false;
  // ChildProcess emits positional exit arguments and an unhandled error throws.
  // oxlint-disable-next-line unicorn/prefer-event-target
  const events = new EventEmitter();
  const child = {
    stdout,
    stderr,
    unref: () => {
      wasUnreferenced = true;
    },
    once: events.once.bind(events),
    fail: (error: Error) => events.emit('error', error),
    exit: (code: number | null = 0, signal: NodeJS.Signals | null = null) => events.emit('exit', code, signal)
  };
  return {child, stdout, stderr, wasUnreferenced: () => wasUnreferenced};
}

export const launchPorts = (overrides: Partial<LaunchPorts> = {}): LaunchPorts => ({
  executeFile: async () => ({stdout: '', stderr: ''}),
  spawn: () => childProcessDouble().child,
  executablePath: process.execPath,
  log: () => {},
  error: () => {},
  ...overrides
});

export const main = (options: Pick<Invocation, 'argv'> & Partial<Omit<Invocation, 'argv'>>) =>
  composeMain({
    argv: options.argv,
    commands: options.commands ?? commandFixture().ports,
    launchInputs: options.launchInputs ?? launchInputs(),
    launcher: options.launcher ?? {platform: 'darwin', ports: launchPorts()},
    parser: options.parser ?? createLaunchParser(),
    reportUsage: options.reportUsage ?? (() => {}),
    setExitCode: options.setExitCode ?? (() => {})
  });
