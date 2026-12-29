/** @file Domain values shared by OSC 52 policy and protocol adapters.
 * ClipboardPolicyPort and ClipboardPolicyOutcome connect the pane policy in
 * osc52.ts to the protocol adapter in osc52-protocol.ts.
 */

/** A finite, payload-free reason reported by domain clipboard policy. */
export type ClipboardFailure =
  | 'mode-denied'
  | 'prompt-rate-limited'
  | 'prompt-refused'
  | 'prompt-expired'
  | 'prompt-failed'
  | 'pane-inactive'
  | 'pane-disposed'
  | 'port-failure';

/** One policy decision, independent of wire encoding and selector errors. */
export type ClipboardPolicyOutcome = ClipboardFailure | 'granted';

/** Prompt decisions distinguish explicit refusal from expiry and display failure. */
export type ClipboardConsentDecision = true | false | 'prompt-expired' | 'prompt-failed';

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
  replyWithApprovedClipboardText: (reply: ClipboardReadReplyPort) => Promise<ClipboardPolicyOutcome>;
  write: (text: string) => Promise<ClipboardPolicyOutcome>;
}>;
