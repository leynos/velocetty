/** @file Domain values shared by OSC 52 policy and protocol adapters. */

/** A finite, payload-free reason reported by domain clipboard policy. */
export type ClipboardFailure =
  | 'mode-denied'
  | 'prompt-rate-limited'
  | 'prompt-refused'
  | 'pane-inactive'
  | 'pane-disposed'
  | 'port-failure';

/** A completed policy outcome or one finite reason for its rejection. */
export type ClipboardDiagnostic = ClipboardFailure | 'granted';

/** A successful domain value or one finite reason for its rejection. */
export type ClipboardResult<Value> =
  | Readonly<{ok: true; value: Value}>
  | Readonly<{ok: false; reason: ClipboardFailure}>;

/** Access modes supported by the restricted clipboard bridge. */
export type ClipboardMode = 'off' | 'write' | 'ask';

/** Returns synthetic clipboard text to the protocol adapter for framing. */
export type ClipboardReadReplyPort = (text: string) => void;

/** Semantic operations exposed by the policy to the OSC 52 adapter. */
export type ClipboardPolicyPort = Readonly<{
  replyWithApprovedClipboardText: (reply: ClipboardReadReplyPort) => Promise<void>;
  write: (text: string) => Promise<void>;
}>;
