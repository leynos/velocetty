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

const adjacentButton = (element: Element, isPrevious: boolean) => {
  const row = element.closest('li');
  const target = isPrevious ? row?.previousElementSibling : row?.nextElementSibling;
  return target?.querySelector<HTMLButtonElement>('[data-rail-select-uid]');
};

const navigateArrow = (event: ReactKeyboardEvent, index: number, parentProps: TabsProps) => {
  const {key} = event;
  const nextIndex = index + (key === 'ArrowUp' ? -1 : 1);
  if (nextIndex < 0 || nextIndex >= parentProps.tabs.length) return;
  const button = adjacentButton(event.currentTarget, nextIndex < index);
  parentProps.onChange(parentProps.tabs[nextIndex].uid);
  button?.focus();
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
  navigateArrow(event, index, parentProps);
};
