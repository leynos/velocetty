/** @file Routes PTY actions through live output handles and injected acknowledgement/diagnostic ports.
 * Ingress reservation creates live handles. Missing handles belong to closed or late sessions,
 * so routing silently ignores them instead of recreating a session on stale output.
 */
import type {Dispatch, Middleware} from 'redux';

import type {SessionPtyDataAction} from '@shared/constants/sessions';
import {isNumber, isObject, isString} from '@shared/types/guards';
import type {OutputRegistry} from '../utils/output-registry';
import {isOutputByteOffset} from '../utils/output-byte-offset';
import type {OutputWriteDiagnosticsPort} from '../utils/output-write-diagnostics';
import {readPluginOutputEnvelope} from './plugin-output-envelope';

export type OutputWiring = Readonly<{
  outputs: OutputRegistry;
  acknowledge: (uid: string, bytes: number) => void;
  diagnostics: OutputWriteDiagnosticsPort;
}>;

// Action identity and payload guards establish the PTY shape before the
// middleware validates optional source metadata added by the transport.
type OutputMetadata = {readonly outputBytes?: unknown};
const hasValidOutputBytes = (action: OutputMetadata): boolean =>
  action.outputBytes === undefined || isOutputByteOffset(action.outputBytes);

type SessionOutputIdentity = {readonly type: 'SESSION_PTY_DATA'; readonly uid: string};
const hasSessionOutputIdentity = (action: unknown): action is SessionOutputIdentity =>
  isObject(action) && 'type' in action && action.type === 'SESSION_PTY_DATA' && 'uid' in action && isString(action.uid);

const isSessionPtyDataAction = (action: unknown): action is SessionPtyDataAction =>
  hasSessionOutputIdentity(action) &&
  'data' in action &&
  isString(action.data) &&
  'now' in action &&
  isNumber(action.now);

export const createWriteMiddleware =
  ({outputs, acknowledge, diagnostics}: OutputWiring): Middleware<{}, unknown, Dispatch> =>
  () =>
  (next) =>
  (forwarded) => {
    const envelope = readPluginOutputEnvelope(forwarded);
    const action = envelope ? envelope.action : forwarded;
    if (isSessionPtyDataAction(action)) {
      const validOffset = hasValidOutputBytes(action);
      if (!validOffset) diagnostics.rejectOutputOffset();
      const {uid, data} = action;
      const group = envelope?.source;
      const bytes = validOffset ? (action.outputBytes ?? null) : null;
      outputs.lookup(uid)?.write({
        data,
        acknowledge: (parsed) => acknowledge(uid, parsed),
        source: group ? {kind: 'group', group} : {kind: 'offset', bytes}
      });
    }
    return next(action);
  };

export default createWriteMiddleware;
