/** @file Parses file paths from the OS "copied files" clipboard format. */
import {isDeepStrictEqual} from 'node:util';
import {fileURLToPath} from 'node:url';

/**
 * Payload shapes this module can read from a clipboard entry.
 *
 * Electron resolves `ClipboardItem.getType` to a `Blob` for the URI-list MIME
 * type; the `string` arm covers test doubles and platforms that hand the list
 * over as text.
 */
export type ClipboardPayload = string | Blob;

/** A single clipboard entry exposes its MIME types and payload getter. */
export type ClipboardItemPort = {
  readonly types: readonly string[];
  /**
   * Resolves to the payload for `type`, or `null` when the platform supplies
   * it in a shape that is not readable text.
   */
  getType(type: string): Promise<ClipboardPayload | null>;
};

/** The subset of Electron's clipboard API needed to read copied files. */
export type ClipboardPort = {
  read(): Promise<readonly ClipboardItemPort[]>;
};

/**
 * MIME type that maps to the operating system's native "copied files"
 * clipboard format (`CF_HDROP` on Windows, `NSFilenamesPboardType` on macOS,
 * and `text/uri-list` on Linux).
 */
export const CLIPBOARD_URI_LIST_MIME = 'text/uri-list';

/**
 * Converts one `file:` URI into an absolute path, or `null` for anything else.
 *
 * @example
 * ```ts
 * toFilePath('file:///tmp/a%20b.txt'); // '/tmp/a b.txt'
 * toFilePath('https://example.com'); // null
 * ```
 */
const toFilePath = (uri: string): string | null => {
  try {
    const url = new URL(uri);
    return url.protocol === 'file:' ? fileURLToPath(url) : null;
  } catch {
    // A malformed URI list must not break paste; skip the offending line.
    return null;
  }
};

/**
 * Extracts absolute file paths from an RFC 2483 URI list.
 *
 * Blank lines and `#` comments are ignored, as are non-`file:` URIs because
 * the terminal paste path only understands local files.
 *
 * Example:
 * - `parseUriList('file:///tmp/a%20b.txt\r\nfile:///tmp/c.txt')` returns
 *   `['/tmp/a b.txt', '/tmp/c.txt']`.
 */
export const parseUriList = (uriList: string): string[] =>
  uriList
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('#'))
    .map((line) => toFilePath(line))
    .filter((path): path is string => path !== null);

/**
 * Reads a clipboard payload as text, returning `null` for a missing payload.
 *
 * @example
 * ```ts
 * await readPayloadText(new Blob(['hi'])); // 'hi'
 * await readPayloadText(null); // null
 * ```
 */
const readPayloadText = async (payload: ClipboardPayload | null): Promise<string | null> => {
  if (payload === null) {
    return null;
  }
  return payload instanceof Blob ? payload.text() : payload;
};

/**
 * Reads absolute file paths from the privileged main-process clipboard.
 *
 * Returns an empty array when the clipboard carries no file list, so callers
 * can fall back to the browser's normal text paste.
 *
 * Example:
 * - A clipboard holding `file:///tmp/a.txt` resolves to `['/tmp/a.txt']`.
 */
export const readClipboardFilePaths = async (clipboard: ClipboardPort): Promise<string[]> => {
  const items = await clipboard.read();
  for (const item of items) {
    if (!item.types.includes(CLIPBOARD_URI_LIST_MIME)) {
      continue;
    }
    const text = await readPayloadText(await item.getType(CLIPBOARD_URI_LIST_MIME));
    if (text !== null) {
      return parseUriList(text);
    }
  }
  return [];
};

export type ClipboardSnapshot =
  | {kind: 'paths'; paths: string[]}
  | {kind: 'no-file-list'; text: string | null}
  | {kind: 'invalid-list'}
  | {kind: 'clipboard-changed'};

type ListedUri = {kind: 'file'; path: string} | {kind: 'non-file'} | {kind: 'invalid'};

function strictListedUri(line: string): ListedUri {
  if (/[\p{Cc}\p{Zl}\p{Zp}]|%(?![\da-f]{2})/iu.test(line) || line !== line.trim()) return {kind: 'invalid'};
  try {
    const uri = new URL(line);
    return uri.protocol === 'file:' ? {kind: 'file', path: fileURLToPath(uri)} : {kind: 'non-file'};
  } catch {
    return {kind: 'invalid'};
  }
}

type CompleteList = {kind: 'paths'; paths: string[]} | {kind: 'non-file'} | {kind: 'invalid'};

function listedUris(text: string): ListedUri[] {
  return text
    .split(/\r?\n/)
    .filter((line) => line.length > 0 && !line.startsWith('#'))
    .map((line) => strictListedUri(line));
}

/** Example: a malformed second URI refuses the first file as well. */
async function readCompleteList(item: ClipboardItemPort): Promise<CompleteList> {
  const text = await readPayloadText(await item.getType(CLIPBOARD_URI_LIST_MIME));
  // Electron may have projected a native Linux URI list to file paths already.
  // An empty projection is ambiguous, so it must never fall back to plain text.
  if (!text) return {kind: 'invalid'};
  const uris = listedUris(text);
  if (uris.length === 0 || uris.some((uri) => uri.kind === 'invalid')) return {kind: 'invalid'};
  const paths = uris.flatMap((uri) => (uri.kind === 'file' ? [uri.path] : []));
  if (paths.length === 0) return {kind: 'non-file'};
  return uris.some((uri) => uri.kind === 'non-file') ? {kind: 'invalid'} : {kind: 'paths', paths};
}

async function readPlainText(items: readonly ClipboardItemPort[]): Promise<ClipboardSnapshot> {
  const plain = items.find((item) => item.types.includes('text/plain'));
  const text = plain ? await readPayloadText(await plain.getType('text/plain')) : null;
  return {kind: 'no-file-list', text};
}

/** Example: a mixed clipboard uses all file items and ignores their text representations. */
async function readItems(items: readonly ClipboardItemPort[]): Promise<ClipboardSnapshot> {
  const files = items.filter((item) => item.types.includes(CLIPBOARD_URI_LIST_MIME));
  if (files.length === 0) return readPlainText(items);
  const lists = await Promise.all(files.map((item) => readCompleteList(item)));
  const paths: string[] = [];
  for (const list of lists) {
    if (list.kind === 'invalid') return {kind: 'invalid-list'};
    if (list.kind === 'paths') paths.push(...list.paths);
  }
  if (paths.length === 0) return readPlainText(items);
  if (lists.some((list) => list.kind === 'non-file')) return {kind: 'invalid-list'};
  return {kind: 'paths', paths};
}

function inventory(items: readonly ClipboardItemPort[]) {
  return items.map(({types}) => types.toSorted());
}

/**
 * Example: refuse text if a file representation appeared during getType().
 * Electron reads payloads lazily and exposes no native generation token.
 * Recheck both inventories and relevant values. An intervening change and
 * reversal between observations remains undetectable.
 */
export async function readClipboardSnapshot(clipboard: ClipboardPort): Promise<ClipboardSnapshot> {
  const initial = await clipboard.read();
  const types = inventory(initial);
  const first = await readItems(initial);
  if (first.kind === 'invalid-list') return first;
  const repeated = await clipboard.read();
  if (!isDeepStrictEqual(types, inventory(repeated))) return {kind: 'clipboard-changed'};
  const second = await readItems(repeated);
  if (!isDeepStrictEqual(first, second)) return {kind: 'clipboard-changed'};
  const final = await clipboard.read();
  return isDeepStrictEqual(types, inventory(final)) ? first : {kind: 'clipboard-changed'};
}
