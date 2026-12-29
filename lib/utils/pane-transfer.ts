/** @file Resolve pane destinations against the live layout by stable identity. */
import type {HyperState, ITermState} from '../../typings/hyper';
import type {PaneMove} from '@shared/types/common';
import {selectTabStrip} from '../selectors/tab-strip';
import findBySession from './term-groups';

/** A nested split resolves to its topmost tab. */
export const paneRoot = (state: ITermState, uid: string) => {
  let group = findBySession(state, uid);
  while (group?.parentUid) group = state.termGroups[group.parentUid];
  return group?.uid;
};

/** Snapshot the visible labels. Tab 2 remains addressable by ID after a reorder. */
export const paneMenu = (state: HyperState, uid: string, selection: string) => {
  const source = paneRoot(state.termGroups, uid);
  const destinations = selectTabStrip(state).flatMap((tab, index) =>
    tab.tabType === 'terminal' && tab.uid !== source ? [{target: tab.uid, number: index + 1, title: tab.title}] : []
  );
  return source ? {uid, source, selection, destinations} : {selection};
};

/** Reject stale moves, e.g. a destination closed while the menu was open. */
export const resolvePaneMove = (state: ITermState, {uid, source, target}: PaneMove) => {
  const active = state.activeSessions[target];
  if (!active || source === target) return null;
  if (paneRoot(state, uid) !== source || paneRoot(state, active) !== target) {
    return null;
  }
  return active;
};
