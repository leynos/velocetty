/** @file Bind a session progress event to the renderer action boundary. */
import type {SessionProgressEvent} from '@shared/types/progress';
import {setSessionProgress} from '../actions/sessions';

/** Example: createProgressDispatcher(dispatch) accepts one session event. */
export const createProgressDispatcher =
  (dispatch: (action: ReturnType<typeof setSessionProgress>) => void) =>
  ({uid, report}: SessionProgressEvent): void => {
    dispatch(setSessionProgress(uid, report));
  };
