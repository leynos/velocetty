/** @file Cancels drags when their source or target tab disappears. */
import {useEffect} from 'react';
import type {ITab} from '../../../typings/hyper';
import type {useRailPointer} from './use-rail-pointer';

const hasMissingDragTab = (tabs: readonly ITab[], sourceUid: string | undefined, targetUid: string | undefined) => {
  const terminalUids = new Set(tabs.flatMap((tab) => (tab.tabType === 'settings' ? [] : [tab.uid])));
  return Boolean((sourceUid && !terminalUids.has(sourceUid)) || (targetUid && !terminalUids.has(targetUid)));
};

export function useRailTabLifecycle(tabs: readonly ITab[], pointer: ReturnType<typeof useRailPointer>) {
  const {candidateRef, dragRef, cancel} = pointer;
  useEffect(() => {
    if (hasMissingDragTab(tabs, candidateRef.current?.sourceUid, dragRef.current?.target?.uid)) cancel();
  }, [tabs, candidateRef, dragRef, cancel]);
}
