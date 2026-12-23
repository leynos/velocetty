/** @file Exercises requests written before the E2E shortcut probe starts watching. */
import {afterEach, describe, expect, test} from 'bun:test';
import type {IpcMainEvent} from 'electron';
import {appendFileSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';

import {withTimeout} from '../e2e/electron-e2e-helpers';
import {getElectronMock, registerElectronMock, resetElectronMock} from '../testUtils/electron-path';

// Each case shares the Electron mock until its afterEach reset.
registerElectronMock();
afterEach(() => resetElectronMock());
const {E2E_COMPLETION_BARRIER_CHANNEL} = await import('../../app/config/e2e-shortcut-driver');
const {startShortcutProbe} = await import('../../app/config/e2e-shortcut-probe');
const {createShortcutProbePorts} = await import('../../app/config/e2e-shortcut-probe-ports');

test.serial('answers an existing press before any change and resumes at the first incomplete line', async () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'velocetty-early-press-'));
  const requestFile = path.join(directory, 'requests.txt');
  const first = Promise.withResolvers<string>();
  const second = Promise.withResolvers<string>();
  const replies: string[] = [];
  let stop: (() => void) | undefined;
  try {
    // The configuration marker can reach the harness before the probe is armed.
    writeFileSync(requestFile, '#1\tctrl+n\n#2\tctrl+');
    stop = startShortcutProbe({
      ports: createShortcutProbePorts(),
      isLaneRunning: true,
      requestFile,
      marker: (line) => {
        if (line.includes('dispatching')) return;
        replies.push(line);
        (replies.length === 1 ? first : second).resolve(line);
      }
    });

    // No window exists yet, so the harness needs a rejection to retry safely.
    expect(await withTimeout(first.promise, 2000)).toContain('rejected #1 ctrl+n');
    appendFileSync(requestFile, 'm\n');
    expect(await withTimeout(second.promise, 2000)).toContain('rejected #2 ctrl+m');
    expect(replies).toHaveLength(2);
  } finally {
    stop?.();
    rmSync(directory, {force: true, recursive: true});
  }
});

describe('starting the probe', () => {
  test.serial('start-up arms the completion barrier the page waits on', () => {
    const registeredChannels: string[] = [];
    let complete: ((event: IpcMainEvent) => void) | undefined;
    let removed: ((event: IpcMainEvent) => void) | undefined;
    const removedChannels: string[] = [];
    getElectronMock().ipcMain.removeListener = (channel, listener) => {
      removedChannels.push(channel);
      removed = listener;
    };
    getElectronMock().ipcMain.on = (channel, listener) => {
      registeredChannels.push(channel);
      complete = listener;
    };
    const directory = mkdtempSync(path.join(tmpdir(), 'velocetty-probe-'));
    const requestFile = path.join(directory, 'requests.txt');
    writeFileSync(requestFile, '', 'utf8');
    let stop: (() => void) | undefined;
    try {
      // The composition root resolves these from the environment; the probe
      // takes them as parameters and never reads the environment itself.
      stop = startShortcutProbe({
        isLaneRunning: true,
        marker: () => {},
        requestFile,
        ports: createShortcutProbePorts()
      });

      // A press blocks on this channel, and the page has no other way to know
      // the main process handled it, so it must be armed before any request.
      expect(registeredChannels).toContain(E2E_COMPLETION_BARRIER_CHANNEL);
      // SAFETY: The production completion adapter only assigns returnValue.
      const event = {returnValue: undefined} as IpcMainEvent;
      complete?.(event);
      expect(event.returnValue).toBe(true);
      stop?.();
      stop?.();
      expect(removedChannels).toEqual([E2E_COMPLETION_BARRIER_CHANNEL]);
      expect(removed).toBe(complete);
    } finally {
      stop?.();
      rmSync(directory, {force: true, recursive: true});
    }
  });

  test.serial('a run that is not the end-to-end lane arms nothing', () => {
    const registeredChannels: string[] = [];
    getElectronMock().ipcMain.on = (channel) => {
      registeredChannels.push(channel);
    };

    startShortcutProbe({
      isLaneRunning: false,
      marker: () => {},
      requestFile: '/tmp/unused-requests.txt',
      ports: createShortcutProbePorts()
    });

    // The probe is dormant in a shipped build: no channel, no watcher.
    expect(registeredChannels).toEqual([]);
  });
});

test.serial('resumes polling when the request file appears after the initial read', async () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'velocetty-late-file-'));
  const requestFile = path.join(directory, 'requests.txt');
  let failures = 0;
  const missing = Promise.withResolvers<void>();
  const reply = Promise.withResolvers<string>();
  const stop = startShortcutProbe({
    ports: createShortcutProbePorts(),
    isLaneRunning: true,
    requestFile,
    marker: (line) => {
      if (line.includes('read failed')) {
        failures++;
        missing.resolve();
      }
      if (line.includes('rejected')) reply.resolve(line);
    }
  });
  try {
    await withTimeout(missing.promise, 2000);
    // Leave the file missing across several 50 ms polls.
    await Bun.sleep(175);
    expect(failures).toBe(1);
    writeFileSync(requestFile, '#1\tctrl+n\n');
    expect(await withTimeout(reply.promise, 2000)).toContain('rejected #1 ctrl+n');
  } finally {
    stop?.();
    rmSync(directory, {force: true, recursive: true});
  }
});
