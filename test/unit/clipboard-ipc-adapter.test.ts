/** @file Guards the Electron clipboard adapter and the IPC handlers it feeds. */
import {beforeAll, beforeEach, expect, spyOn, test} from 'bun:test';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';

import type {ClipboardTypePayload, IpcHandleListener} from '../testUtils/electron-path';
import {getElectronMock, registerElectronMock, resetElectronMock} from '../testUtils/electron-path';
import {importFresh} from '../testUtils/import-fresh';

/** A file URI list, the payload type Electron supplies as a `Blob`. */
const uriListType = 'text/uri-list';

/**
 * A real platform path, and the `file:` URI that decodes back to it.
 *
 * The adapter hands the payload to `fileURLToPath`, which rejects a POSIX-shaped
 * `file:///tmp/...` on Windows because that URI carries no drive letter. Building
 * both sides from one `node:path` path keeps the fixture valid wherever it runs;
 * `clipboard-paths.test.ts` owns the URI-to-path behaviour itself, so these tests
 * only need a payload the parser will accept.
 */
const tempPath = (name: string): string => path.join(tmpdir(), name);
const tempUri = (name: string): string => pathToFileURL(tempPath(name)).href;

// The mock registry resolves its window without inspecting Electron's native sender.
// SAFETY: no other event property is used by these handlers.
const unusedIpcEvent = {} as Electron.IpcMainEvent;

let handlers: Map<string, IpcHandleListener>;
let writtenText: string[];
let registerClipboardIpcHandlers: typeof import('../../app/clipboard').registerClipboardIpcHandlers;

/** Takes the handler `registerClipboardIpcHandlers` registered for `channel`. */
const handlerFor = (channel: string): IpcHandleListener => {
  const handler = handlers.get(channel);
  if (!handler) {
    throw new Error(`Expected a handler for ${channel}.`);
  }
  return handler;
};

/**
 * Replaces the clipboard mock's `read` with a fixed list of entries.
 *
 * The properties are reassigned on the existing object rather than swapping in
 * a new one: `app/clipboard.ts` destructures `clipboard` from the Electron
 * module at evaluation time, so a replacement object would never be seen.
 */
const stubClipboardEntries = (
  entries: ReadonlyArray<{types: string[]; getType: (type: string) => Promise<ClipboardTypePayload>}>
) => {
  const clipboard = getElectronMock().clipboard;
  if (!clipboard) {
    throw new Error('Expected the Electron mock to expose a clipboard.');
  }
  clipboard.read = async () => [...entries];
};

beforeAll(async () => {
  handlers = new Map();
  writtenText = [];

  resetElectronMock();
  registerElectronMock();
  // `app/clipboard.ts` reads `ipcMain.handle` from the Electron module before
  // any test body runs, so the registering stub has to be in place first.
  getElectronMock().ipcMain.handle = (channel, handler) => {
    handlers.set(channel, handler);
  };

  ({registerClipboardIpcHandlers} = await importFresh<typeof import('../../app/clipboard')>(
    '../../app/clipboard',
    'clipboard_ipc_adapter_unit'
  ));
});

beforeEach(() => {
  handlers.clear();
  writtenText = [];
  const clipboard = getElectronMock().clipboard;
  if (!clipboard) {
    throw new Error('Expected the Electron mock to expose a clipboard.');
  }
  clipboard.read = async () => [];
  clipboard.readText = () => '';
  clipboard.writeText = (text) => {
    writtenText.push(text);
  };
});

test('registers a handler for each clipboard command', () => {
  registerClipboardIpcHandlers();

  expect([...handlers.keys()].toSorted()).toEqual([
    'clipboard.readFileArguments',
    'clipboard.readFilePaths',
    'clipboard.readText',
    'clipboard.writeText'
  ]);
});

test('reads file paths from a Blob payload', async () => {
  // A real `Blob` rather than a shaped object: `isClipboardPayload` narrows on
  // `instanceof Blob`, so a plain object would take the rejection branch and
  // this test would pass for the wrong reason.
  stubClipboardEntries([{types: [uriListType], getType: async () => new Blob([tempUri('a b.txt')])}]);
  registerClipboardIpcHandlers();

  expect(await handlerFor('clipboard.readFilePaths')(unusedIpcEvent)).toEqual([tempPath('a b.txt')]);
});

test('reads file paths from a string payload', async () => {
  stubClipboardEntries([{types: [uriListType], getType: async () => tempUri('plain.txt')}]);
  registerClipboardIpcHandlers();

  expect(await handlerFor('clipboard.readFilePaths')(unusedIpcEvent)).toEqual([tempPath('plain.txt')]);
});

test('drops an unreadable payload instead of passing it on', async () => {
  // A bookmark object is a real Electron payload shape for a non-URI type, and
  // it is neither a `Blob` nor a string. The adapter must drop it so the parser
  // never has to decode an `unknown`.
  let payloadReads = 0;
  stubClipboardEntries([
    {
      types: [uriListType],
      getType: async () => {
        payloadReads += 1;
        return {title: 'bookmark', url: 'file:///tmp/bookmark.txt'};
      }
    }
  ]);
  registerClipboardIpcHandlers();

  expect(await handlerFor('clipboard.readFilePaths')(unusedIpcEvent)).toEqual([]);
  // The adapter asks for the type before rejecting it, so this also proves the
  // empty result came from the rejection branch and not from a skipped read.
  expect(payloadReads).toBe(1);
});

test('passes clipboard text through unchanged', () => {
  const clipboard = getElectronMock().clipboard;
  if (!clipboard) {
    throw new Error('Expected the Electron mock to expose a clipboard.');
  }
  clipboard.readText = () => 'copied text';
  registerClipboardIpcHandlers();

  expect(handlerFor('clipboard.readText')(unusedIpcEvent)).toBe('copied text');
});

test('writes the requested text to the clipboard', () => {
  registerClipboardIpcHandlers();

  handlerFor('clipboard.writeText')(unusedIpcEvent, 'pasted text');

  expect(writtenText).toEqual(['pasted text']);
});

test('formats only for sessions belonging to the sending window', async () => {
  const registry = getElectronMock().BrowserWindow;
  const previous = registry.fromWebContents;
  const session = {shell: process.platform === 'win32' ? 'pwsh.exe' : 'bash', pty: {process: 'pwsh'}};
  // SAFETY: the mock uses sender identity only; no WebContents method is read.
  const senderA = {} as Electron.WebContents;
  // SAFETY: the mock uses sender identity only; no WebContents method is read.
  const senderB = {} as Electron.WebContents;
  // SAFETY: this handler reads only the sender field from the IPC event.
  const eventA = {sender: senderA} as Electron.IpcMainEvent;
  // SAFETY: this handler reads only the sender field from the IPC event.
  const eventB = {sender: senderB} as Electron.IpcMainEvent;
  const sessionsA = new Map<string, typeof session>();
  const sessionsB = new Map([['active', session]]);
  registry.fromWebContents = (sender) => {
    if (sender === senderA) return {sessions: sessionsA, isDestroyed: () => false};
    if (sender === senderB) return {sessions: sessionsB, isDestroyed: () => false};
    return null;
  };
  const warning = spyOn(console, 'warn').mockImplementation(() => {});
  try {
    stubClipboardEntries([{types: [uriListType], getType: async () => tempUri("O'Brien.txt")}]);
    registerClipboardIpcHandlers('darwin');
    const read = handlerFor('clipboard.readFileArguments');
    expect(await read(eventA, 'active')).toBe('');
    expect(await read(eventB, 'active')).toBe(`'${tempPath("O'Brien.txt").replaceAll("'", "''")}'`);
    expect(await read(eventB, 'other')).toBe('');
    stubClipboardEntries([
      {
        types: [uriListType],
        getType: async () => {
          sessionsB.delete('active');
          return tempUri('closed.txt');
        }
      }
    ]);
    expect(await read(eventB, 'active')).toBe('');
  } finally {
    warning.mockRestore();
    registry.fromWebContents = previous;
  }
});

function requestId(reason: string) {
  if (reason === 'invalid-uid') return 42;
  return reason === 'missing-session' ? 'missing' : 'private-id';
}

for (const reason of [
  'missing-window',
  'invalid-uid',
  'missing-session',
  'changed-session',
  'destroyed-window',
  'unsupported-shell',
  'invalid-list',
  'read-failed'
] as const) {
  test(`refuses ${reason} without logging paths or session identifiers`, async () => {
    const registry = getElectronMock().BrowserWindow;
    const previous = registry.fromWebContents;
    const session = {shell: 'bash', pty: {process: reason === 'unsupported-shell' ? 'private' : 'bash'}};
    const sessions = new Map([['private-id', session]]);
    let destroyed = false;
    registry.fromWebContents = () => (reason === 'missing-window' ? null : {sessions, isDestroyed: () => destroyed});
    const warning = spyOn(console, 'warn').mockImplementation(() => {});
    try {
      stubClipboardEntries([
        {
          types: [uriListType, 'text/plain'],
          getType: async () => {
            if (reason === 'changed-session') sessions.set('private-id', {...session});
            if (reason === 'destroyed-window') destroyed = true;
            if (reason === 'read-failed') throw new Error('private');
            return tempUri('private') + (reason === 'invalid-list' ? '\nfile:///bad%zz' : '');
          }
        }
      ]);
      registerClipboardIpcHandlers('darwin');
      const id = requestId(reason);
      expect(await handlerFor('clipboard.readFileArguments')(unusedIpcEvent, id)).toBe('');
      expect(warning.mock.calls).toEqual([['[Clipboard] Refused file paste', {reason, shell: 'unknown'}]]);
    } finally {
      warning.mockRestore();
      registry.fromWebContents = previous;
    }
  });
}

test('uses every file item or checked text without logging successes', async () => {
  const registry = getElectronMock().BrowserWindow;
  const previous = registry.fromWebContents;
  const sessions = new Map([['active', {shell: 'bash', pty: {process: 'pwsh'}}]]);
  const warning = spyOn(console, 'warn').mockImplementation(() => {});
  registry.fromWebContents = () => ({sessions, isDestroyed: () => false});
  try {
    registerClipboardIpcHandlers('darwin');
    const read = () => handlerFor('clipboard.readFileArguments')(unusedIpcEvent, 'active');
    expect(await read()).toBeNull();
    stubClipboardEntries([{types: ['text/plain'], getType: async () => ''}]);
    expect(await read()).toBeNull();
    const plain = {types: ['text/plain'], getType: async () => 'plain'};
    stubClipboardEntries([plain]);
    expect(await read()).toBe('plain');
    const browserUrl = 'https://example.org/docs';
    stubClipboardEntries([
      {
        types: [uriListType, 'text/plain'],
        getType: async (type: string) => (type === 'text/plain' ? browserUrl : `${browserUrl}\r\n`)
      }
    ]);
    expect(await read()).toBe(browserUrl);
    const files = ['a', 'b'].map((name) => ({types: [uriListType], getType: async () => tempUri(name)}));
    stubClipboardEntries([plain, ...files]);
    expect(await read()).toBe(['a', 'b'].map((name) => `'${tempPath(name)}'`).join(' '));
    expect(warning).not.toHaveBeenCalled();
    stubClipboardEntries([
      plain,
      {
        types: [uriListType],
        getType: async () => {
          sessions.clear();
          return tempUri('file');
        }
      }
    ]);
    expect(await read()).toBe('');
  } finally {
    warning.mockRestore();
    registry.fromWebContents = previous;
  }
});
