/**
 * @file Redux middleware that writes PTY data directly to terminal instances.
 *
 * Responsibilities:
 * - Intercept `SESSION_PTY_DATA` actions and write data to the corresponding
 *   terminal instance for performance (bypassing React reconciliation).
 *
 * Usage:
 * - Include in the middleware chain via `applyMiddleware`.
 */
import type {Dispatch, Middleware} from 'redux';

import type {SessionPtyDataAction} from '@shared/constants/sessions';
import type {HyperActions, HyperState} from '../../typings/hyper';
import {isNumber, isObject, isString} from '@shared/types/guards';
import {asSessionId} from '@shared/types/common';
import {transport} from '../transport';
import {findTerminalOutput, isOutputByteOffset} from '../utils/terminal-output';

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

const writeMiddleware: Middleware<{}, HyperState, Dispatch<HyperActions>> = () => (next) => (action) => {
  if (isSessionPtyDataAction(action) && hasValidOutputBytes(action)) {
    findTerminalOutput(action.uid)?.write(
      action.data,
      (bytes) => {
        transport.emit('session output ack', {uid: asSessionId(action.uid), bytes});
      },
      action.outputBytes ?? null
    );
  }
  return next(action);
};

export default writeMiddleware;
