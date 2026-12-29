/**
 * @file Bind session progress events to Redux actions.
 * lib/containers/terms.ts supplies the dispatcher to onProgress so that
 * the terminal adapter can report progress without knowing about Redux.
 */
import type {SessionProgressEvent} from '@shared/types/progress';
import {setSessionProgress} from '../actions/sessions';

/** Example: createProgressDispatcher(dispatch) accepts one session event. */
export const createProgressDispatcher =
  (dispatch: (action: ReturnType<typeof setSessionProgress>) => void) =>
  ({uid, report}: SessionProgressEvent): void => {
    dispatch(setSessionProgress(uid, report));
  };
