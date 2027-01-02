/** @file Replaces execFile with a safe argv recorder for the CLI subprocess test. */
import {writeFileSync} from 'node:fs';
import {promisify} from 'node:util';

import {mock} from 'bun:test';
import {z} from 'zod';

const capturePath = process.env.VELOCETTY_CLI_CAPTURE_PATH;
if (!capturePath) {
  throw new Error('The CLI launch capture path was not provided.');
}

const launchRequestSchema = z.tuple([z.string(), z.array(z.string())]);

const captureRequest = (parameters: readonly unknown[]) => {
  const request = launchRequestSchema.safeParse(parameters.slice(0, 2));
  if (!request.success) {
    throw new TypeError('The CLI requested execFile with an unsupported argument shape.');
  }
  const [file, args] = request.data;
  writeFileSync(capturePath, JSON.stringify({args, file}), 'utf8');
  return {stderr: '', stdout: ''};
};

const captureExecFile = (...parameters: unknown[]): undefined => {
  captureRequest(parameters);
  return undefined;
};

Object.defineProperty(captureExecFile, promisify.custom, {
  value: async (...parameters: unknown[]) => captureRequest(parameters)
});
const childProcess = await import('node:child_process');
await mock.module('node:child_process', () => ({...childProcess, execFile: captureExecFile}));
const patchedChildProcess = await import('node:child_process');
if (!Object.is(patchedChildProcess.execFile, captureExecFile)) {
  throw new Error('The CLI launch capture could not intercept execFile safely.');
}
