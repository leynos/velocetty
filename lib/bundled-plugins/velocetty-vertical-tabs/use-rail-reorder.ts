/** @file Composes pointer and keyboard root-tab moves for the vertical rail. */
import type {ITab} from '../../../typings/hyper';
import {useRailKeyboard} from './use-rail-keyboard';
import {useRailPointer} from './use-rail-pointer';
import type {MoveRootTab} from './use-rail-pointer';
import {useRailTabLifecycle} from './use-rail-tab-lifecycle';

export type {MoveRootTab, RailDrag} from './use-rail-pointer';

/** Exposes a stable gesture contract to the rail view. */
export function useRailReorder(tabs: readonly ITab[], onMoveTab: MoveRootTab) {
  const pointer = useRailPointer(onMoveTab);
  const keyboard = useRailKeyboard(tabs, onMoveTab, pointer.railRef);
  useRailTabLifecycle(tabs, pointer);
  return {...pointer, ...keyboard};
}
