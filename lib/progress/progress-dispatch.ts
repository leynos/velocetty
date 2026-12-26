/** @file Bind a session progress event to the renderer action boundary. */
import type {SessionProgressEvent} from '@shared/types/progress';
import type {HyperDispatch} from '../../typings/hyper';
import {setSessionProgress} from '../actions/sessions';

/** Example: createProgressDispatcher(dispatch) accepts one session event. */
export const createProgressDispatcher =
  (dispatch: HyperDispatch) =>
  ({uid, report}: SessionProgressEvent): void => {
    dispatch(setSessionProgress(uid, report));
  };
