/** @file Verify fixture bytes before the Chafa manifest loader releases them to play.ts. */
import {createHash} from 'node:crypto';

/** For example, reject a modified zoom trace even if its filename matches. */
export function verifyTrace(bytes: Uint8Array, trace: {path: string; sha256: string}) {
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  if (sha256 !== trace.sha256) throw new Error(`Trace digest mismatch: ${trace.path}`);
}
