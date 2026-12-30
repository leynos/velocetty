/**
 * @file Renders the `SplitPane` component used by
 * `lib/components/term-group.tsx` to size sibling panes in horizontal and
 * vertical term layouts.
 *
 * Responsibilities:
 * - Preserve the total size of the two panes adjacent to a divider during
 *   drag and double-click resize operations.
 * - Honour the `direction`, `sizes`, `borderColor`, and `onResize` props that
 *   define the caller contract for pane layout and resize feedback.
 *
 * Resize invariants:
 * - Keep emitted pane sizes within the inclusive `[0, 1]` range.
 * - Preserve the combined size of the two panes beside the active divider.
 * - Clamp drag deltas when either pane reaches its minimum size of `0`.
 * - Keep panes outside the active divider fixed while only the adjacent pair
 *   flexes during a resize gesture.
 */

import React, {useState, useEffect, useRef, useCallback, forwardRef} from 'react';

import sum from 'lodash/sum';

import type {SplitPaneProps} from '../../typings/hyper';
import * as styles from './split-pane.module.css';

const {
  splitpaneDivider: splitpaneDividerClass,
  splitpaneDividerHorizontal: splitpaneDividerHorizontalClass,
  splitpaneDividerVertical: splitpaneDividerVerticalClass,
  splitpanePane: splitpanePaneClass,
  splitpanePanes: splitpanePanesClass,
  splitpanePanesHorizontal: splitpanePanesHorizontalClass,
  splitpanePanesVertical: splitpanePanesVerticalClass,
  splitpaneShim: splitpaneShimClass
} = styles;

const KEYBOARD_RESIZE_STEP = 0.05;
const KEYBOARD_PAGE_RESIZE_STEP = 0.1;

const resizeAdjacentPanes = (sizes: number[], index: number, nextLeadingPaneSize: number) => {
  const nextSizes = [...sizes];
  const leadingSize = sizes.at(index);
  const trailingSize = sizes.at(index + 1);
  if (leadingSize === undefined || trailingSize === undefined) return nextSizes;
  const pairTotal = leadingSize + trailingSize;
  const clampedLeadingPaneSize = Math.min(Math.max(nextLeadingPaneSize, 0), pairTotal);

  nextSizes[index] = clampedLeadingPaneSize;
  nextSizes[index + 1] = pairTotal - clampedLeadingPaneSize;

  return nextSizes;
};

type DragPaneInput = {
  sizes: number[];
  index: number;
  pointer: number;
  dragStartPointer: number;
  containerSize: number;
};

const dragPaneSizes = ({sizes, index, pointer, dragStartPointer, containerSize}: DragPaneInput): number[] | null => {
  const leadingSize = sizes.at(index);
  const trailingSize = sizes.at(index + 1);
  if (leadingSize === undefined || trailingSize === undefined) return null;

  const nextSizes = [...sizes];
  const delta = Math.abs(dragStartPointer - pointer) / containerSize;
  if (pointer > dragStartPointer) {
    const clampedDelta = Math.min(delta, trailingSize);
    nextSizes[index] = leadingSize + clampedDelta;
    nextSizes[index + 1] = trailingSize - clampedDelta;
  } else {
    const clampedDelta = Math.min(delta, leadingSize);
    nextSizes[index] = leadingSize - clampedDelta;
    nextSizes[index + 1] = trailingSize + clampedDelta;
  }
  return nextSizes;
};

/**
 * Maps each keyboard key to a function that computes the next leading-pane
 * size. Returns `null` when the key does not apply for the current
 * orientation.
 */
type KeyResizeAction = (isVertical: boolean, current: number, total: number) => number | null;

/**
 * The keys with a resize meaning, keyed by `KeyboardEvent.key`.
 *
 * `satisfies` keeps the literal keys available to `isResizeKey` below while
 * still checking every action against the shared signature.
 */
const KEY_RESIZE_ACTIONS = {
  ArrowLeft: (v, c) => (v ? c - KEYBOARD_RESIZE_STEP : null),
  ArrowRight: (v, c) => (v ? c + KEYBOARD_RESIZE_STEP : null),
  ArrowUp: (v, c) => (v ? null : c - KEYBOARD_RESIZE_STEP),
  ArrowDown: (v, c) => (v ? null : c + KEYBOARD_RESIZE_STEP),
  PageUp: (_v, c) => c - KEYBOARD_PAGE_RESIZE_STEP,
  PageDown: (_v, c) => c + KEYBOARD_PAGE_RESIZE_STEP,
  Home: () => 0,
  End: (_v: boolean, _c: number, total: number) => total
} satisfies Record<string, KeyResizeAction>;

/** Narrows an arbitrary `KeyboardEvent.key` to one this component handles. */
const isResizeKey = (key: string): key is keyof typeof KEY_RESIZE_ACTIONS => Object.hasOwn(KEY_RESIZE_ACTIONS, key);

/**
 * Returns the next leading-pane size for a keyboard resize event, or `null`
 * when the key is not a recognized resize key for the current orientation.
 */
function computeKeyResizeTarget(
  key: string,
  isVertical: boolean,
  currentSize: number,
  pairTotal: number
): number | null {
  if (!isResizeKey(key)) {
    return null;
  }

  return KEY_RESIZE_ACTIONS[key](isVertical, currentSize, pairTotal);
}

type KeyResizeInput = {
  key: string;
  isVertical: boolean;
  sizes: number[];
  index: number;
};

const keyResizeTarget = ({key, isVertical, sizes, index}: KeyResizeInput): number | null => {
  const leadingSize = sizes.at(index);
  const trailingSize = sizes.at(index + 1);
  if (leadingSize === undefined || trailingSize === undefined) return null;
  return computeKeyResizeTarget(key, isVertical, leadingSize, leadingSize + trailingSize);
};

const SplitPane = forwardRef(function SplitPane(props: SplitPaneProps, ref: React.ForwardedRef<HTMLDivElement>) {
  const dragPanePosition = useRef<number>(0);
  const dragOffset = useRef<number>(0);
  const dragWindow = useRef<Window | null>(null);
  const dragTarget = useRef<HTMLElement | null>(null);
  const paneIndex = useRef<number>(0);
  const dragPointerAxisRef = useRef<'clientX' | 'clientY'>(props.direction === 'horizontal' ? 'clientY' : 'clientX');
  const dragD1Ref = useRef<'height' | 'width'>(props.direction === 'horizontal' ? 'height' : 'width');
  const dragD2Ref = useRef<'top' | 'left'>(props.direction === 'horizontal' ? 'top' : 'left');
  const dragStartPointerRef = useRef<number>(0);
  const panesSize = useRef<number[] | null>(null);
  const paneContainerSize = useRef<number | null>(null);
  const lastEmittedSizesRef = useRef<number[] | null>(null);
  const [dragging, setDragging] = useState(false);

  // Use a ref to access latest props without recreating callbacks during drag
  const propsRef = useRef(props);
  useEffect(() => {
    propsRef.current = props;
  }, [props]);

  const handleAutoResize = (ev: React.MouseEvent<HTMLElement>, index: number) => {
    ev.preventDefault();

    paneIndex.current = index;

    const sizes_ = getSizes();
    sizes_[paneIndex.current] = 0;
    sizes_[paneIndex.current + 1] = 0;

    const availableWidth = 1 - sum(sizes_);
    sizes_[paneIndex.current] = availableWidth / 2;
    sizes_[paneIndex.current + 1] = availableWidth / 2;

    propsRef.current.onResize(sizes_);
  };

  const handleDragStart = (ev: React.MouseEvent<HTMLElement>, index: number) => {
    ev.preventDefault();
    const target = ev.currentTarget;
    const parent = target.parentElement;
    const dragWindow_ = target.ownerDocument.defaultView;
    if (!parent || !dragWindow_) {
      return;
    }
    setDragging(true);
    dragWindow.current = dragWindow_;
    dragWindow_.addEventListener('mousemove', onDrag);
    dragWindow_.addEventListener('mouseup', onDragEnd);
    dragTarget.current = target;
    dragPointerAxisRef.current = propsRef.current.direction === 'horizontal' ? 'clientY' : 'clientX';
    dragD1Ref.current = propsRef.current.direction === 'horizontal' ? 'height' : 'width';
    dragD2Ref.current = propsRef.current.direction === 'horizontal' ? 'top' : 'left';
    dragStartPointerRef.current = ev[dragPointerAxisRef.current];
    const dividerRect = dragTarget.current.getBoundingClientRect();
    dragPanePosition.current = dragStartPointerRef.current;
    dragOffset.current = dragStartPointerRef.current - dividerRect[dragD2Ref.current];
    paneIndex.current = index;
    panesSize.current = getSizes();
    paneContainerSize.current = parent.getBoundingClientRect()[dragD1Ref.current];
    lastEmittedSizesRef.current = getSizes();
  };

  const getSizes = useCallback(() => {
    const {sizes} = propsRef.current;
    let sizes_: number[];

    if (sizes) {
      sizes_ = [...sizes.asMutable()];
    } else {
      const total = propsRef.current.children.length;
      const count = Array.from({length: total}, () => 1 / total);

      sizes_ = count;
    }
    return sizes_;
  }, []);

  const resizePanePair = useCallback(
    (index: number, nextLeadingPaneSize: number) => {
      const sizes_ = getSizes();
      const nextSizes = resizeAdjacentPanes(sizes_, index, nextLeadingPaneSize);
      if (nextSizes.every((size, nextIndex) => size === sizes_[nextIndex])) {
        return;
      }

      propsRef.current.onResize(nextSizes);
    },
    [getSizes]
  );

  const onDrag = useCallback((ev: MouseEvent) => {
    if (!panesSize.current || !paneContainerSize.current) {
      return;
    }
    const axis = dragPointerAxisRef.current;
    const i = paneIndex.current;
    const pointer = ev[axis];
    const dividerPosition = pointer - dragOffset.current;
    const sizes_ = dragPaneSizes({
      sizes: panesSize.current,
      index: i,
      pointer,
      dragStartPointer: dragPanePosition.current,
      containerSize: paneContainerSize.current
    });
    if (!sizes_) return;
    dragTarget.current?.style.setProperty(dragD2Ref.current, `${dividerPosition}px`);
    if (lastEmittedSizesRef.current && sizes_.every((size, index) => size === lastEmittedSizesRef.current?.[index])) {
      return;
    }

    lastEmittedSizesRef.current = [...sizes_];
    propsRef.current.onResize(sizes_);
  }, []);

  const onDragEnd = useCallback(() => {
    dragWindow.current?.removeEventListener('mousemove', onDrag);
    dragWindow.current?.removeEventListener('mouseup', onDragEnd);
    dragWindow.current = null;
    dragTarget.current?.style.removeProperty('left');
    dragTarget.current?.style.removeProperty('top');
    dragTarget.current = null;
    panesSize.current = null;
    paneContainerSize.current = null;
    dragOffset.current = 0;
    lastEmittedSizesRef.current = null;
    setDragging(false);
  }, [onDrag]);

  useEffect(() => {
    return () => {
      onDragEnd();
    };
  }, [onDragEnd]);

  const handleKeyResize = (event: React.KeyboardEvent<HTMLElement>, index: number) => {
    const nextLeadingPaneSize = keyResizeTarget({
      key: event.key,
      isVertical: propsRef.current.direction === 'vertical',
      sizes: getSizes(),
      index
    });

    if (nextLeadingPaneSize === null) {
      return;
    }

    event.preventDefault();
    resizePanePair(index, nextLeadingPaneSize);
  };

  const {children, direction, borderColor} = props;
  const sizeProperty = direction === 'horizontal' ? 'height' : 'width';
  const separatorOrientation = direction === 'vertical' ? 'vertical' : 'horizontal';
  // workaround for the fact that if we don't specify
  // sizes, sometimes flex fails to calculate the
  // right height for the horizontal panes
  const sizes = props.sizes || Array.from({length: children.length}, () => 1 / children.length);
  const sizeAt = (index: number) => sizes.at(index) ?? 1 / children.length;
  return (
    <div
      className={`${splitpanePanesClass} ${direction === 'vertical' ? splitpanePanesVerticalClass : splitpanePanesHorizontalClass}`}
      ref={ref}
    >
      {children.map((child, i) => {
        const cumulativeBefore = sum(sizes.slice(0, i));
        const leadingSize = sizeAt(i);
        const trailingSize = sizeAt(i + 1);
        const style = {
          // flexBasis doesn't work for the first horizontal pane, height need to be specified
          [sizeProperty]: `${leadingSize * 100}%`,
          flexBasis: `${leadingSize * 100}%`,
          flexGrow: 0
        };

        return (
          <React.Fragment key={i}>
            <div className={splitpanePaneClass} style={style}>
              {child}
            </div>
            {i < children.length - 1 ? (
              <hr
                onMouseDown={(e) => handleDragStart(e, i)}
                onDoubleClick={(e) => handleAutoResize(e, i)}
                onKeyDown={(event) => handleKeyResize(event, i)}
                tabIndex={0}
                aria-label="Resize panes"
                aria-orientation={separatorOrientation}
                aria-valuemin={Math.round(cumulativeBefore * 100)}
                aria-valuemax={Math.round((cumulativeBefore + leadingSize + trailingSize) * 100)}
                aria-valuenow={Math.round((cumulativeBefore + leadingSize) * 100)}
                style={{backgroundColor: borderColor}}
                className={`${splitpaneDividerClass} ${direction === 'vertical' ? splitpaneDividerVerticalClass : splitpaneDividerHorizontalClass}`}
              />
            ) : null}
          </React.Fragment>
        );
      })}
      <div style={{display: dragging ? 'block' : 'none'}} className={splitpaneShimClass} />
    </div>
  );
});

SplitPane.displayName = 'SplitPane';

export default SplitPane;
