/** @file Domain values shared by OSC 52 policy and protocol adapters. */

/** A finite, payload-free reason reported by domain clipboard policy. */
export type ClipboardFailure =
  | 'mode-denied'
  | 'prompt-rate-limited'
  | 'prompt-refused'
  | 'pane-inactive'
  | 'pane-disposed'
  | 'port-failure';

/** A protocol-specific rejection that never includes request contents. */
export type ClipboardProtocolFailure =
  | 'malformed-request'
  | 'unsupported-selector'
  | 'request-too-large'
  | 'empty-payload'
  | 'encoded-payload-too-large'
  | 'invalid-base64'
  | 'non-canonical-base64'
  | 'decoded-payload-too-large'
  | 'invalid-utf8'
  | 'text-too-large';

/** A completed policy outcome or one finite reason for its rejection. */
export type ClipboardDiagnostic = ClipboardFailure | ClipboardProtocolFailure | 'granted';

/** A successful domain value or one finite reason for its rejection. */
export type ClipboardResult<Value> =
  | Readonly<{ok: true; value: Value}>
  | Readonly<{ok: false; reason: ClipboardFailure}>;

/** Access modes supported by the restricted clipboard bridge. */
export type {Osc52Mode as ClipboardMode} from '@shared/types/clipboard';

/** Returns synthetic clipboard text to the protocol adapter for framing. */
export type ClipboardReadReplyPort = (text: string) => void;

/** Semantic operations exposed by the policy to the OSC 52 adapter. */
export type ClipboardPolicyPort = Readonly<{
  replyWithApprovedClipboardText: (reply: ClipboardReadReplyPort) => Promise<ClipboardDiagnostic>;
  write: (text: string) => Promise<ClipboardDiagnostic>;
}>;
