/**
 * @file Exports the root Redux reducer assembled with `combineReducers`.
 *
 * Responsibilities:
 * - Compose the `ui`, `sessions`, `termGroups`, and `settingsTab` reducers.
 * - Provide a typed root reducer using `Reducer` and `ReducersMapObject`.
 *
 * Usage:
 * - Import as the application root reducer when creating the Redux store.
 */
import {combineReducers} from 'redux';
import {SESSION_SET_ACTIVE} from '@shared/constants/sessions';
import findBySession from '../utils/term-groups';
import type {ReducersMapObject} from 'redux';

import type {HyperActions, HyperState} from '../../typings/hyper';

import sessions from './sessions';
import settingsTab from './settings-tab';
import termGroups from './term-groups';
import ui from './ui';

const reducers: ReducersMapObject<HyperState, HyperActions> = {
  ui,
  sessions,
  termGroups,
  settingsTab
};

const reduceSlices = combineReducers(reducers);

// An activation can arrive after a pane closes. Reject it before any slice
// changes focus, including the Settings surface and the activity indicators.
const rootReducer = (state: HyperState | undefined, action: HyperActions): HyperState => {
  if (action.type !== SESSION_SET_ACTIVE) return reduceSlices(state, action);
  if (!state || !action.uid) return reduceSlices(state, action);
  if (!Object.hasOwn(state.sessions.sessions, action.uid)) return state;
  return findBySession(state.termGroups, action.uid) ? reduceSlices(state, action) : state;
};

export default rootReducer;
