/** @file Keyboard moves, focus restoration and announcements for vertical tabs. */
import {useEffect, useRef, useState} from 'react';
import type {RefObject} from 'react';
import type {ITab} from '../../../typings/hyper';
import type {MoveRootTab} from './use-rail-pointer';

const targetForMove = (tabs: readonly ITab[], sourceUid: string, direction: 'up' | 'down') => {
  const terminalUids = tabs.flatMap((tab) => (tab.tabType === 'settings' ? [] : [tab.uid]));
  const index = terminalUids.indexOf(sourceUid);
  const targetIndex = index + (direction === 'up' ? -1 : 1);
  const targetUid = terminalUids[targetIndex];
  if (index === -1 || !targetUid) return null;
  return {targetUid, targetIndex, sourceIndex: index, count: terminalUids.length};
};

const restoreFocus = (rail: HTMLElement | null, focusUid: string) => {
  const buttons = rail?.querySelectorAll<HTMLButtonElement>('[data-rail-select-uid]') ?? [];
  [...buttons].find((button) => button.dataset.railSelectUid === focusUid)?.focus();
};

export function useRailKeyboard(tabs: readonly ITab[], onMoveTab: MoveRootTab, railRef: RefObject<HTMLElement | null>) {
  const pendingFocusUid = useRef<string | null>(null);
  const [announcement, setAnnouncement] = useState({text: '', revision: 0});
  const moveByKeyboard = (sourceUid: string, direction: 'up' | 'down') => {
    const target = targetForMove(tabs, sourceUid, direction);
    if (!target) return;
    pendingFocusUid.current = sourceUid;
    onMoveTab(sourceUid, target.targetUid, direction === 'up' ? 'before' : 'after');
    setAnnouncement(({revision}) => ({
      text: `Moved tab from position ${target.sourceIndex + 1} to position ${target.targetIndex + 1} of ${target.count}`,
      revision: revision + 1
    }));
  };
  useEffect(() => {
    const focusUid = pendingFocusUid.current;
    if (!focusUid) return;
    restoreFocus(railRef.current, focusUid);
    pendingFocusUid.current = null;
  }, [tabs, railRef]);
  return {announcement: announcement.text, announcementRevision: announcement.revision, moveByKeyboard};
}
