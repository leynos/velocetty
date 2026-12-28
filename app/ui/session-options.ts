/**
 * @file Validate renderer requests before window-sessions.ts creates a PTY.
 *
 * Reject unexpected fields at the RPC boundary and restore branded identifiers
 * before the request reaches the session factory or plug-in decorators.
 */
import {z} from 'zod';
import type {sessionExtraOptions} from '@shared/types/common';
import {asProfileId, asSessionId} from '../utils/shared-ids';

export class InvalidSessionExtraOptionsError extends Error {
  readonly code = 'INVALID_SESSION_EXTRA_OPTIONS';

  constructor(message: string) {
    super(message);
    this.name = 'InvalidSessionExtraOptionsError';
  }
}

const sessionExtraOptionsSchema: z.ZodType<sessionExtraOptions> = z
  .object({
    requestId: z.uuid().optional(),
    cwd: z.string().optional(),
    splitDirection: z.enum(['HORIZONTAL', 'VERTICAL']).optional(),
    activeUid: z.string().transform(asSessionId).nullable().optional(),
    isNewGroup: z.boolean().optional(),
    rows: z.number().optional(),
    cols: z.number().optional(),
    shell: z.string().optional(),
    shellArgs: z.array(z.string()).optional(),
    profile: z.string().transform(asProfileId).optional()
  })
  .strict();

/** Example: parseSessionExtraOptions({rows: 25}) accepts the requested height. */
export const parseSessionExtraOptions = (payload: sessionExtraOptions = {}): sessionExtraOptions => {
  const parsed = sessionExtraOptionsSchema.safeParse(payload);
  if (parsed.success) return parsed.data;

  const [issue] = parsed.error.issues;
  if (issue.code === 'unrecognized_keys') {
    throw new InvalidSessionExtraOptionsError(`Session option "${issue.keys.join(', ')}" is not supported.`);
  }

  if (issue.path.length > 0) {
    throw new InvalidSessionExtraOptionsError(`Session option "${String(issue.path[0])}" is invalid: ${issue.message}`);
  }

  throw new InvalidSessionExtraOptionsError('Session options payload must be an object.');
};
