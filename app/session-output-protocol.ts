/** @file Validates output IPC and counts bytes in UID-prefixed PTY frames. */
import {isOutputByteOffset} from './utils/offset-admission';
import {utf8ByteLength} from './utils/utf8-byte-length';
import {z} from 'zod';
import type {SessionId} from '@shared/types/common';
import {asSessionId} from './utils/shared-ids';

export type OutputProtocolWarning = {category: 'invalid-payload'; uid?: SessionId};
export type OutputParseResult<T> = {kind: 'accepted'; payload: T} | {kind: 'rejected'; warning: OutputProtocolWarning};
const uidSchema = z.uuid().transform(asSessionId);
const outputUidSchema = z.object({uid: uidSchema});
const outputAckSchema = z.object({uid: uidSchema, bytes: z.number().int().nonnegative().refine(isOutputByteOffset)});
const outputRestoreSchema = z.object({uid: uidSchema, token: z.number().int().nonnegative()});
export type OutputAcknowledgement = z.infer<typeof outputAckSchema>;
export type OutputRestoreRequest = z.infer<typeof outputRestoreSchema>;

function parsePayload<T>(schema: z.ZodType<T>, payload: unknown): OutputParseResult<T> {
  const parsed = schema.safeParse(payload);
  if (parsed.success) return {kind: 'accepted', payload: parsed.data};
  const identity = outputUidSchema.safeParse(payload);
  return {
    kind: 'rejected',
    warning: identity.success ? {category: 'invalid-payload', uid: identity.data.uid} : {category: 'invalid-payload'}
  };
}

/** Returns typed acknowledgement fields or a content-free validation warning.
 * Example: parseOutputAcknowledgement({uid, bytes: 12}).
 */
export const parseOutputAcknowledgement = (payload: unknown): OutputParseResult<OutputAcknowledgement> =>
  parsePayload(outputAckSchema, payload);

/** Returns a typed restore request or a warning containing only a validated UID.
 * Example: parseOutputRestoreRequest({uid, token: 1}).
 */
export const parseOutputRestoreRequest = (payload: unknown): OutputParseResult<OutputRestoreRequest> =>
  parsePayload(outputRestoreSchema, payload);

/** Counts only the decoded PTY payload, excluding its routing prefix. Ignores empty or mismatched frames.
 * Example: sessionOutputByteLength({uid, data: uid + 'é'}) returns 2.
 */
export function sessionOutputByteLength({uid, data}: {uid: string; data: string | undefined}): number | undefined {
  if (data === undefined || !data.startsWith(uid)) return undefined;
  const output = data.slice(uid.length);
  return output.length > 0 ? utf8ByteLength(output) : undefined;
}
