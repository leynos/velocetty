/** @file Guards the Electron clipboard adapter and the IPC handlers it feeds. */
import {beforeAll, beforeEach, expect, spyOn, test} from 'bun:test';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import type {IpcMain} from 'electron';

import type {ClipboardTypePayload} from '../testUtils/electron-path';
import {getElectronMock, registerElectronMock, resetElectronMock} from '../testUtils/electron-path';
import {rendererEvent} from '../testUtils/renderer-event';
import {createClipboardAdapter, registerClipboardIpcHandlers} from '../../app/clipboard';
import type {ClipboardIpcPorts, ClipboardWindowPort} from '../../app/clipboard';
import {createRendererDocumentRegistry} from '../../app/renderer-requests';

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

const trustedEvent = rendererEvent();
const documents = createRendererDocumentRegistry();
documents.registerRenderer(trustedEvent.sender, trustedEvent.sender.mainFrame.url);

let handlers: Map<string, Parameters<IpcMain['handle']>[1]>;
let writtenText: string[];
let currentWindow: ClipboardWindowPort | null;
let windowFromWebContents: ClipboardIpcPorts['windowFromWebContents'];

const ipc: Pick<IpcMain, 'handle'> = {
  handle: (channel, handler) => {
    handlers.set(channel, handler);
  }
};

/** Takes the handler `registerClipboardIpcHandlers` registered for `channel`. */
const handlerFor = (channel: string): Parameters<IpcMain['handle']>[1] => {
  const handler = handlers.get(channel);
  if (!handler) {
    throw new Error(`Expected a handler for ${channel}.`);
  }
  return handler;
};

/** Replaces the clipboard mock's `read` with a fixed list of entries. */
const stubClipboardEntries = (
  entries: ReadonlyArray<{types: string[]; getType: (type: string) => Promise<ClipboardTypePayload>}>
) => {
  const clipboard = getElectronMock().clipboard;
  if (!clipboard) {
    throw new Error('Expected the Electron mock to expose a clipboard.');
  }
  clipboard.read = async () => [...entries];
};

beforeAll(() => {
  handlers = new Map();
  writtenText = [];

  resetElectronMock();
  registerElectronMock();
});

beforeEach(() => {
  handlers.clear();
  writtenText = [];
  currentWindow = null;
  windowFromWebContents = () => currentWindow;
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

const register = (platform: NodeJS.Platform = process.platform) => {
  const clipboard = getElectronMock().clipboard;
  if (!clipboard) throw new Error('Expected the Electron mock to expose a clipboard.');
  registerClipboardIpcHandlers(ipc, documents.ownsDocument, {
    clipboard: createClipboardAdapter(clipboard),
    windowFromWebContents,
    platform,
    foregroundExecutable: () => 'bash'
  });
};

test('registers a handler for each clipboard command', () => {
  register();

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
  register();

  expect(await handlerFor('clipboard.readFilePaths')(trustedEvent)).toEqual([tempPath('a b.txt')]);
});

test('reads file paths from a string payload', async () => {
  stubClipboardEntries([{types: [uriListType], getType: async () => tempUri('plain.txt')}]);
  register();

  expect(await handlerFor('clipboard.readFilePaths')(trustedEvent)).toEqual([tempPath('plain.txt')]);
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
  register();

  expect(await handlerFor('clipboard.readFilePaths')(trustedEvent)).toEqual([]);
  // The adapter asks for the type before rejecting it, so this also proves the
  // empty result came from the rejection branch and not from a skipped read.
  expect(payloadReads).toBe(1);
});

test('passes clipboard text through unchanged', async () => {
  const clipboard = getElectronMock().clipboard;
  if (!clipboard) {
    throw new Error('Expected the Electron mock to expose a clipboard.');
  }
  clipboard.readText = () => 'copied text';
  register();

  expect(await handlerFor('clipboard.readText')(trustedEvent)).toBe('copied text');
});

test('writes the requested text to the clipboard', () => {
  register();

  handlerFor('clipboard.writeText')(trustedEvent, 'pasted text');

  expect(writtenText).toEqual(['pasted text']);
});

test('formats only for sessions belonging to the sending window', async () => {
  const previous = windowFromWebContents;
  const otherEvent = rendererEvent();
  documents.registerRenderer(otherEvent.sender, otherEvent.sender.mainFrame.url);
  const session = {
    shell: process.platform === 'win32' ? 'pwsh.exe' : 'bash',
    pty: {process: 'pwsh'},
    write: () => {}
  };
  const sendingSessions = new Map<string, typeof session>();
  const otherSessions = new Map([['active', session]]);
  windowFromWebContents = (sender) => {
    if (sender === trustedEvent.sender) return {sessions: sendingSessions, isDestroyed: () => false};
    if (sender === otherEvent.sender) return {sessions: otherSessions, isDestroyed: () => false};
    return null;
  };
  const warning = spyOn(console, 'warn').mockImplementation(() => {});
  try {
    stubClipboardEntries([{types: [uriListType], getType: async () => tempUri("O'Brien.txt")}]);
    register('darwin');
    const read = handlerFor('clipboard.readFileArguments');
    expect(await read(trustedEvent, 'active')).toBe('');
    expect(await read(otherEvent, 'active')).toBe(`'${tempPath("O'Brien.txt").replaceAll("'", "''")}'`);
    expect(await read(otherEvent, 'other')).toBe('');
    stubClipboardEntries([
      {
        types: [uriListType],
        getType: async () => {
          otherSessions.delete('active');
          return tempUri('closed.txt');
        }
      }
    ]);
    expect(await read(otherEvent, 'active')).toBe('');
  } finally {
    warning.mockRestore();
    windowFromWebContents = previous;
  }
});

function requestId(reason: string) {
  return reason === 'missing-session' ? 'missing' : 'private-id';
}

test('rejects malformed session IDs before the clipboard handler runs', () => {
  const previous = windowFromWebContents;
  windowFromWebContents = () => {
    throw new Error('Clipboard handler was reached');
  };
  const warning = spyOn(console, 'warn').mockImplementation(() => {});
  try {
    register();
    const read = handlerFor('clipboard.readFileArguments');
    for (const uid of [42, '']) {
      expect(() => read(trustedEvent, uid)).toThrow('Invalid command arguments');
    }
    expect(warning.mock.calls).toEqual([
      [
        '[renderer-request]',
        {channel: 'clipboard.readFileArguments', category: 'invalid-arguments', senderId: 17, count: 1}
      ]
    ]);
  } finally {
    warning.mockRestore();
    windowFromWebContents = previous;
  }
});

for (const reason of [
  'missing-window',
  'missing-session',
  'changed-session',
  'destroyed-window',
  'unsupported-shell',
  'invalid-list',
  'read-failed'
] as const) {
  test(`refuses ${reason} without logging paths or session identifiers`, async () => {
    const previous = windowFromWebContents;
    const session = {
      shell: 'bash',
      pty: {process: reason === 'unsupported-shell' ? 'private' : 'bash'},
      write: () => {}
    };
    const sessions = new Map([['private-id', session]]);
    let destroyed = false;
    windowFromWebContents = () => (reason === 'missing-window' ? null : {sessions, isDestroyed: () => destroyed});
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
      register('darwin');
      const id = requestId(reason);
      expect(await handlerFor('clipboard.readFileArguments')(trustedEvent, id)).toBe('');
      expect(warning.mock.calls).toEqual([['[Clipboard] Refused file paste', {reason, shell: 'unknown'}]]);
    } finally {
      warning.mockRestore();
      windowFromWebContents = previous;
    }
  });
}

test('uses every file item or checked text without logging successes', async () => {
  const previous = windowFromWebContents;
  const sessions = new Map([['active', {shell: 'bash', pty: {process: 'pwsh'}, write: () => {}}]]);
  const warning = spyOn(console, 'warn').mockImplementation(() => {});
  windowFromWebContents = () => ({sessions, isDestroyed: () => false});
  try {
    register('darwin');
    const read = () => handlerFor('clipboard.readFileArguments')(trustedEvent, 'active');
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
    windowFromWebContents = previous;
  }
});

test('unregistered documents cannot reach window or clipboard ports', () => {
  const clipboard = getElectronMock().clipboard;
  if (!clipboard) throw new Error('Expected clipboard fixture');
  const read = spyOn(clipboard, 'read');
  const readText = spyOn(clipboard, 'readText');
  const writeText = spyOn(clipboard, 'writeText');
  let lookups = 0;
  windowFromWebContents = () => {
    lookups++;
    return null;
  };
  try {
    register();
    const requests = [
      ['clipboard.readFileArguments', ['00000000-0000-4000-8000-000000000001']],
      ['clipboard.readFilePaths', []],
      ['clipboard.readText', []],
      ['clipboard.writeText', ['private']]
    ] as const;
    for (const [channel, args] of requests) {
      expect(() => handlerFor(channel)(rendererEvent(), ...args)).toThrow('Unrecognized renderer');
    }
    expect(lookups).toBe(0);
    expect(read).not.toHaveBeenCalled();
    expect(readText).not.toHaveBeenCalled();
    expect(writeText).not.toHaveBeenCalled();
  } finally {
    read.mockRestore();
    readText.mockRestore();
    writeText.mockRestore();
  }
});
