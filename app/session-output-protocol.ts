/** @file Validates output IPC and counts bytes in UID-prefixed PTY frames. */
import {Buffer} from 'node:buffer';
import {z} from 'zod';
import type {BackpressureDiagnosticsPort} from './runtime/output-diagnostics';
import {asSessionId} from './utils/shared-ids';

type OutputProtocolDiagnostics = Pick<BackpressureDiagnosticsPort, 'recordRejectedIpc'>;
const uidSchema = z.uuid().transform(asSessionId);
const outputUidSchema = z.object({uid: uidSchema});
const outputAckSchema = z.object({uid: uidSchema, bytes: z.number().int().nonnegative()});
const outputRestoreSchema = z.object({uid: uidSchema, token: z.number().int().nonnegative()});
export type OutputAcknowledgement = z.infer<typeof outputAckSchema>;
export type OutputRestoreRequest = z.infer<typeof outputRestoreSchema>;

function parsePayload<T>(
  schema: z.ZodType<T>,
  payload: unknown,
  diagnostics: OutputProtocolDiagnostics
): T | undefined {
  const parsed = schema.safeParse(payload);
  if (parsed.success) return parsed.data;
  const identity = outputUidSchema.safeParse(payload);
  diagnostics.recordRejectedIpc(
    identity.success ? {category: 'invalid-payload', uid: identity.data.uid} : {category: 'invalid-payload'}
  );
  return undefined;
}

/** Validates parser acknowledgements and reports invalid metadata without its contents.
 * Example: parseOutputAcknowledgement({uid, bytes: 12}, diagnostics).
 */
export const parseOutputAcknowledgement = (
  payload: unknown,
  diagnostics: OutputProtocolDiagnostics
): OutputAcknowledgement | undefined => parsePayload(outputAckSchema, payload, diagnostics);

/** Validates restore requests before they reach a session channel.
 * Example: parseOutputRestoreRequest({uid, token: 1}, diagnostics).
 */
export const parseOutputRestoreRequest = (
  payload: unknown,
  diagnostics: OutputProtocolDiagnostics
): OutputRestoreRequest | undefined => parsePayload(outputRestoreSchema, payload, diagnostics);

/** Counts only the decoded PTY payload, excluding its routing prefix. Ignores empty or mismatched frames.
 * Example: sessionOutputByteLength({uid, data: uid + 'é'}) returns 2.
 */
export function sessionOutputByteLength({uid, data}: {uid: string; data: string | undefined}): number | undefined {
  if (data === undefined || !data.startsWith(uid)) return undefined;
  const output = data.slice(uid.length);
  return output.length > 0 ? Buffer.byteLength(output, 'utf8') : undefined;
}
