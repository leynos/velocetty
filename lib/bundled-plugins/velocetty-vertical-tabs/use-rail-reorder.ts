/** @file Pointer and keyboard gestures for the bundled rail's root-tab move port. */
import type {KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent} from 'react';
import {useCallback, useEffect, useRef, useState} from 'react';

import type {ITab, TabsProps} from '../../../typings/hyper';
import type {TabMovePosition} from '@shared/tabs/reorder';

export type RailDropTarget = {uid: string; position: TabMovePosition};
export type RailDrag = {sourceUid: string; target: RailDropTarget | null};
export type MoveRootTab = (sourceUid: string, targetUid: string, position: TabMovePosition) => void;

type Candidate = {
  sourceUid: string;
  pointerId: number;
  startX: number;
  startY: number;
  button: HTMLButtonElement;
};

type Point = {x: number; y: number};
const DRAG_THRESHOLD_PX = 6;
const SCROLL_EDGE_PX = 24;
const SCROLL_STEP_PX = 10;

const isInside = (point: Point, rect: DOMRect) =>
  point.x >= rect.left && point.x <= rect.right && point.y >= rect.top && point.y <= rect.bottom;

/** Finds a terminal-row insertion point without using generated CSS classes. */
const findDropTarget = (rail: HTMLElement | null, list: HTMLElement | null, point: Point): RailDropTarget | null => {
  if (!rail || !list) return null;
  if (!isInside(point, rail.getBoundingClientRect())) return null;
  const rows = [...list.querySelectorAll<HTMLLIElement>('[data-terminal-tab-uid]')];
  if (rows.length === 0) return null;
  for (const row of rows) {
    const bounds = row.getBoundingClientRect();
    if (point.y < bounds.top + bounds.height / 2) {
      return {uid: row.dataset.terminalTabUid ?? '', position: 'before'};
    }
  }
  return {uid: rows.at(-1)?.dataset.terminalTabUid ?? '', position: 'after'};
};

const sameTarget = (left: RailDropTarget | null, right: RailDropTarget | null) =>
  left?.uid === right?.uid && left?.position === right?.position;

const scrollNearEdge = (list: HTMLElement, pointerY: number) => {
  const bounds = list.getBoundingClientRect();
  const before = list.scrollTop;
  if (pointerY < bounds.top + SCROLL_EDGE_PX) list.scrollTop -= SCROLL_STEP_PX;
  if (pointerY > bounds.bottom - SCROLL_EDGE_PX) list.scrollTop += SCROLL_STEP_PX;
  return list.scrollTop !== before;
};

const scrollRailAtPointer = (rail: HTMLElement | null, list: HTMLElement | null, point: Point) => {
  if (!rail) return false;
  if (!list) return false;
  if (!isInside(point, rail.getBoundingClientRect())) return false;
  return scrollNearEdge(list, point.y);
};

/** Owns one gesture and releases all window listeners and scrolling on exit. */
export function useRailReorder(tabs: readonly ITab[], onMoveTab: MoveRootTab) {
  const railRef = useRef<HTMLElement | null>(null);
  const rowsRef = useRef<HTMLUListElement | null>(null);
  const candidateRef = useRef<Candidate | null>(null);
  const dragRef = useRef<RailDrag | null>(null);
  const pointerRef = useRef<Point>({x: 0, y: 0});
  const suppressedClickUid = useRef<string | null>(null);
  const pendingFocusUid = useRef<string | null>(null);
  const [drag, setDrag] = useState<RailDrag | null>(null);
  const [announcement, setAnnouncement] = useState('');

  const cancel = useCallback(() => {
    const candidate = candidateRef.current;
    candidateRef.current = null;
    dragRef.current = null;
    setDrag(null);
    if (candidate?.button.hasPointerCapture(candidate.pointerId)) {
      candidate.button.releasePointerCapture(candidate.pointerId);
    }
  }, []);

  const updateTarget = useCallback((point: Point) => {
    const current = dragRef.current;
    if (!current) return;
    const target = findDropTarget(railRef.current, rowsRef.current, point);
    if (sameTarget(current.target, target)) return;
    const next = {sourceUid: current.sourceUid, target};
    dragRef.current = next;
    setDrag(next);
  }, []);

  const onPointerDown = (event: ReactPointerEvent<HTMLButtonElement>, sourceUid: string) => {
    if (event.button !== 0 || !event.isPrimary) return;
    suppressedClickUid.current = null;
    candidateRef.current = {
      sourceUid,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      button: event.currentTarget
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const candidate = candidateRef.current;
    if (!candidate || candidate.pointerId !== event.pointerId) return;
    const point = {x: event.clientX, y: event.clientY};
    pointerRef.current = point;
    if (!dragRef.current) {
      const distance = Math.hypot(point.x - candidate.startX, point.y - candidate.startY);
      if (distance < DRAG_THRESHOLD_PX) return;
      dragRef.current = {sourceUid: candidate.sourceUid, target: null};
      setDrag(dragRef.current);
      suppressedClickUid.current = candidate.sourceUid;
    }
    event.preventDefault();
    updateTarget(point);
  };

  const onPointerUp = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const candidate = candidateRef.current;
    if (!candidate || candidate.pointerId !== event.pointerId) return;
    const current = dragRef.current;
    const target = current && findDropTarget(railRef.current, rowsRef.current, {x: event.clientX, y: event.clientY});
    if (current && target) onMoveTab(current.sourceUid, target.uid, target.position);
    cancel();
  };

  const shouldSelect = (uid: string) => {
    if (suppressedClickUid.current !== uid) return true;
    suppressedClickUid.current = null;
    return false;
  };

  const moveByKeyboard = (sourceUid: string, direction: 'up' | 'down') => {
    const terminalUids = tabs.flatMap((tab) => (tab.tabType === 'settings' ? [] : [tab.uid]));
    const index = terminalUids.indexOf(sourceUid);
    const targetIndex = index + (direction === 'up' ? -1 : 1);
    const targetUid = terminalUids[targetIndex];
    if (index === -1 || !targetUid) return;
    pendingFocusUid.current = sourceUid;
    onMoveTab(sourceUid, targetUid, direction === 'up' ? 'before' : 'after');
    setAnnouncement(`Moved tab to position ${targetIndex + 1} of ${terminalUids.length}`);
  };

  useEffect(() => {
    const candidate = candidateRef.current;
    const terminalUids = new Set(tabs.flatMap((tab) => (tab.tabType === 'settings' ? [] : [tab.uid])));
    const targetUid = dragRef.current?.target?.uid;
    if ((candidate && !terminalUids.has(candidate.sourceUid)) || (targetUid && !terminalUids.has(targetUid))) cancel();
    const focusUid = pendingFocusUid.current;
    if (focusUid) {
      const buttons = railRef.current?.querySelectorAll<HTMLButtonElement>('[data-rail-select-uid]') ?? [];
      [...buttons].find((button) => button.dataset.railSelectUid === focusUid)?.focus();
      pendingFocusUid.current = null;
    }
  }, [tabs, cancel]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || !candidateRef.current) return;
      event.preventDefault();
      cancel();
    };
    const onBlur = () => cancel();
    globalThis.window.addEventListener('keydown', onKeyDown);
    globalThis.window.addEventListener('blur', onBlur);
    return () => {
      globalThis.window.removeEventListener('keydown', onKeyDown);
      globalThis.window.removeEventListener('blur', onBlur);
      candidateRef.current = null;
    };
  }, [cancel]);

  useEffect(() => {
    if (!drag) return;
    let frame = 0;
    const tick = () => {
      if (scrollRailAtPointer(railRef.current, rowsRef.current, pointerRef.current)) updateTarget(pointerRef.current);
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [drag, updateTarget]);

  return {
    railRef,
    rowsRef,
    drag,
    announcement,
    onPointerDown,
    onPointerMove,
    onPointerUp,
    cancel,
    shouldSelect,
    moveByKeyboard
  };
}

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
