/** @file Spatial hit testing and edge scrolling for vertical rail gestures. */
import type {TabMovePosition} from '@shared/tabs/reorder';

export type RailDropTarget = {uid: string; position: TabMovePosition};
export type Point = {x: number; y: number};
const SCROLL_EDGE_PX = 24;
const SCROLL_STEP_PX = 10;

const isInside = (point: Point, rect: DOMRect) =>
  point.x >= rect.left && point.x <= rect.right && point.y >= rect.top && point.y <= rect.bottom;

/** Finds a terminal-row insertion point without using generated CSS classes. */
export const findDropTarget = (
  rail: HTMLElement | null,
  list: HTMLElement | null,
  point: Point
): RailDropTarget | null => {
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

export const sameTarget = (left: RailDropTarget | null, right: RailDropTarget | null) =>
  left?.uid === right?.uid && left?.position === right?.position;

const scrollNearEdge = (list: HTMLElement, pointerY: number) => {
  const bounds = list.getBoundingClientRect();
  const before = list.scrollTop;
  if (pointerY < bounds.top + SCROLL_EDGE_PX) list.scrollTop -= SCROLL_STEP_PX;
  if (pointerY > bounds.bottom - SCROLL_EDGE_PX) list.scrollTop += SCROLL_STEP_PX;
  return list.scrollTop !== before;
};

export const scrollRailAtPointer = (rail: HTMLElement | null, list: HTMLElement | null, point: Point) => {
  if (!rail) return false;
  if (!list) return false;
  if (!isInside(point, rail.getBoundingClientRect())) return false;
  return scrollNearEdge(list, point.y);
};
