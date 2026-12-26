/** @file Keyboard navigation and root-tab move chords for the vertical rail. */
import type {KeyboardEvent as ReactKeyboardEvent} from 'react';
import type {ITab, TabsProps} from '../../../typings/hyper';
import type {useRailReorder} from './use-rail-reorder';

type RailKeyContext = {
  tab: ITab;
  index: number;
  parentProps: TabsProps;
  reorder: ReturnType<typeof useRailReorder>;
};

const moveDirection = (key: string) => (key === 'ArrowUp' ? 'up' : 'down');

const navigateArrow = (key: string, index: number, parentProps: TabsProps) => {
  const nextIndex = index + (key === 'ArrowUp' ? -1 : 1);
  if (nextIndex >= 0 && nextIndex < parentProps.tabs.length) parentProps.onChange(parentProps.tabs[nextIndex].uid);
};

/** Routes move chords separately from ordinary arrow navigation. */
export const handleRailKey = (event: ReactKeyboardEvent, context: RailKeyContext) => {
  const {tab, index, parentProps, reorder} = context;
  const isArrow = event.key === 'ArrowUp' || event.key === 'ArrowDown';
  if (!isArrow) return;
  event.preventDefault();
  if (event.altKey && event.shiftKey) {
    if (tab.tabType !== 'settings') reorder.moveByKeyboard(tab.uid, moveDirection(event.key));
    return;
  }
  navigateArrow(event.key, index, parentProps);
};
