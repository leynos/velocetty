/** @file Domain values shared by OSC 52 policy and protocol adapters. */

/** A finite, payload-free reason reported by OSC 52 policy. */
export type ClipboardFailure =
  | 'malformed-request'
  | 'unsupported-selector'
  | 'request-too-large'
  | 'empty-payload'
  | 'encoded-payload-too-large'
  | 'invalid-base64'
  | 'non-canonical-base64'
  | 'decoded-payload-too-large'
  | 'invalid-utf8'
  | 'text-too-large'
  | 'mode-denied'
  | 'prompt-rate-limited'
  | 'prompt-refused'
  | 'pane-inactive'
  | 'pane-disposed'
  | 'port-failure';

/** A completed policy outcome or one finite reason for its rejection. */
export type ClipboardDiagnostic = ClipboardFailure | 'granted';

/** A successful value or one finite reason for its rejection. */
export type ClipboardResult<Value> =
  | Readonly<{ok: true; value: Value}>
  | Readonly<{ok: false; reason: ClipboardFailure}>;

/** The only OSC 52 selectors the application currently accepts. */
export type ClipboardRequest = Readonly<{selector: '' | 'c'; payload: string}>;

/** A pane-owned OSC 52 reply before transport framing is applied. */
export type ClipboardReply = Readonly<{selector: '' | 'c'; payload: string}>;

/** Access modes supported by the restricted clipboard bridge. */
export type ClipboardMode = 'off' | 'write' | 'ask';
