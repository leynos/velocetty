/** @file Pane-scoped OSC 52 clipboard policy. No clipboard payload enters diagnostics. */
export type ClipboardMode = 'off' | 'write' | 'ask';
export type ClipboardPorts = Readonly<{
  mode: () => ClipboardMode;
  confirmRead: (signal: AbortSignal) => Promise<boolean>;
  read: () => Promise<string>;
  write: (text: string) => Promise<void>;
  reply: (data: string) => void;
  now: () => number;
}>;
const maxBytes = 65_536;
const maxEncoded = Math.ceil(maxBytes / 3) * 4;

type ClipboardRequest = Readonly<{selector: '' | 'c'; payload: string}>;

function decode({payload}: ClipboardRequest) {
  if (!payload || payload.length > maxEncoded) return;
  const binary = atob(payload);
  if (binary.length > maxBytes || btoa(binary) !== payload) return;
  return new TextDecoder('utf-8', {fatal: true}).decode(
    Uint8Array.from(binary, (character) => character.codePointAt(0) ?? 0)
  );
}

function encode(text: string) {
  if (text.length > maxBytes) return;
  const bytes = new TextEncoder().encode(text);
  if (bytes.length > maxBytes) return;
  let binary = '';
  for (const byte of bytes) binary += String.fromCodePoint(byte);
  return btoa(binary);
}

/** Share the prompt limit across panes. Example: a second prompt within ten seconds is dropped. */
export function promptLimiter() {
  let next = -Infinity;
  return (now: number) => {
    if (now < next) return false;
    next = now + 10_000;
    return true;
  };
}

async function query(
  ports: ClipboardPorts,
  signal: AbortSignal,
  allowPrompt: (now: number) => boolean,
  {selector}: ClipboardRequest
) {
  const canRead = () => !signal.aborted && ports.mode() === 'ask';
  if (!canRead() || !allowPrompt(ports.now())) return;
  if (!(await ports.confirmRead(signal)) || !canRead()) return;
  const result = encode(await ports.read());
  if (result !== undefined && canRead()) ports.reply('\x1B]52;' + selector + ';' + result + '\x1B\\');
}

function parseRequest(data: string): ClipboardRequest | undefined {
  if (data.length > maxEncoded + 2) return;
  const separator = data.indexOf(';');
  if (separator !== 0 && !data.startsWith('c;')) return;
  return {payload: data.slice(separator + 1), selector: separator === 0 ? '' : 'c'};
}

const windowLimit = promptLimiter();

/** Example: pass handle to registerOscHandler(52, handle) and dispose on pane teardown. */
export function paneClipboard(ports: ClipboardPorts, allowPrompt = windowLimit) {
  const lifetime = new AbortController();
  const {signal} = lifetime;
  async function handle(data: string) {
    try {
      const request = parseRequest(data);
      if (signal.aborted || !request) return true;
      const {payload} = request;
      if (payload === '?') await query(ports, signal, allowPrompt, request);
      else if (ports.mode() === 'write' || ports.mode() === 'ask') {
        const text = decode(request);
        if (text !== undefined) await ports.write(text);
      }
    } catch {
      // Bad base64, invalid UTF-8 and clipboard errors all fail closed.
    }
    return true;
  }
  return {handle, dispose: () => lifetime.abort()};
}
