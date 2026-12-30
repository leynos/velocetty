/** @file Bundled vertical-tab fork, rendered through the host's Tabs props. */
import type {MouseEvent, RefObject} from 'react';
import {useEffect, useRef, useState} from 'react';

import type {ITab, TabProps, TabsProps} from '../../../typings/hyper';
import {decorate, getTabProps, subscribeTabDecorationUpdates} from '../../utils/plugins';
import NewTabButton from '../../components/new-tab';
import {useRailReorder, type MoveRootTab, type RailDrag} from './use-rail-reorder';
import {handleRailKey} from './rail-keyboard';
import * as styles from './rail.module.css';

type Reorder = ReturnType<typeof useRailReorder>;

type RailRowProps = {
  tab: ITab;
  index: number;
  parentProps: TabsProps;
  activeRow: RefObject<HTMLButtonElement | null>;
  reorder: Reorder;
  drag: RailDrag | null;
};

const handleMiddleClick = (event: MouseEvent, onClose: () => void) => {
  if (event.button !== 1) return;
  event.preventDefault();
  onClose();
};

const RailLabel = ({props}: {props: TabProps}) => (
  <>
    <span className={styles.label}>
      <span className={styles.title}>{props.text}</span>
      {props.tabDecoration?.subtitle && <span className={styles.subtitle}>{props.tabDecoration.subtitle}</span>}
    </span>
    {props.hasActivity && <span className={styles.activity} role="img" aria-label="Activity" />}
    {props.tabDecoration?.badges?.map((badge, badgeIndex) => (
      <span key={`${badge.text ?? badge.icon ?? ''}-${badgeIndex}`} className={styles.badge} title={badge.tooltip}>
        {badge.text ?? badge.icon}
      </span>
    ))}
  </>
);

const RailSelect = ({
  tab,
  index,
  parentProps,
  activeRow,
  reorder,
  decorated
}: Omit<RailRowProps, 'drag'> & {decorated: TabProps}) => (
  <button
    type="button"
    ref={tab.isActive ? activeRow : undefined}
    className={styles.select}
    aria-current={decorated.isActive ? 'page' : undefined}
    aria-keyshortcuts={tab.tabType === 'settings' ? undefined : 'Alt+Shift+ArrowUp Alt+Shift+ArrowDown'}
    data-rail-select-uid={tab.uid}
    title={decorated.text}
    onClick={() => {
      if (reorder.shouldSelect(tab.uid)) decorated.onSelect();
    }}
    onAuxClick={(event) => handleMiddleClick(event, decorated.onClose)}
    onPointerDown={tab.tabType === 'settings' ? undefined : (event) => reorder.onPointerDown(event, tab.uid)}
    onPointerMove={reorder.onPointerMove}
    onPointerUp={reorder.onPointerUp}
    onPointerCancel={reorder.cancel}
    onLostPointerCapture={reorder.cancel}
    onKeyDown={(event) => handleRailKey(event, {tab, index, parentProps, reorder})}
  >
    <RailLabel props={decorated} />
  </button>
);

const RailRow = ({tab, index, parentProps, activeRow, reorder, drag}: RailRowProps) => {
  const {onChange, onClose, tabs} = parentProps;
  const decorated = getTabProps({...tab, tabIndex: index}, parentProps, {
    text: tab.title === '' ? 'Shell' : tab.title,
    isFirst: index === 0,
    isLast: index === tabs.length - 1,
    borderColor: parentProps.borderColor,
    isActive: tab.isActive,
    hasActivity: tab.hasActivity,
    onSelect: () => onChange(tab.uid),
    onClose: () => onClose(tab.uid)
  });

  return (
    <DecoratedRow
      {...decorated}
      tab={tab}
      index={index}
      activeRow={activeRow}
      parentProps={parentProps}
      reorder={reorder}
      drag={drag}
    />
  );
};

const RowControl = ({tab, index, parentProps, activeRow, reorder, drag, ...decorated}: RailRowProps & TabProps) => {
  return (
    <li
      data-terminal-tab-uid={tab.tabType === 'settings' ? undefined : tab.uid}
      className={styles.row}
      data-rail-active={decorated.isActive ? '' : undefined}
      data-rail-dragging={drag?.sourceUid === tab.uid ? '' : undefined}
      data-rail-drop={drag?.target?.uid === tab.uid ? drag.target.position : undefined}
    >
      {decorated.customChildrenBefore}
      <RailSelect
        tab={tab}
        index={index}
        parentProps={parentProps}
        activeRow={activeRow}
        reorder={reorder}
        decorated={decorated}
      />
      <button type="button" className={styles.close} aria-label={`Close ${decorated.text}`} onClick={decorated.onClose}>
        ×
      </button>
      {decorated.customChildren}
    </li>
  );
};

const DecoratedRow = decorate(RowControl, 'Tab', {cacheKey: 'VerticalTab'});

/**
 * Shows one scrollable tab rail without remounting any terminal surface.
 *
 * @example
 * <VerticalTabsRail {...tabsProps} onMoveTab={moveRootTab} /> // one rail
 */
export function VerticalTabsRail(props: TabsProps & {onMoveTab: MoveRootTab}) {
  const activeUid = props.tabs.find((tab) => tab.isActive)?.uid;
  const activeRow = useRef<HTMLButtonElement | null>(null);
  const [, setDecorationVersion] = useState(0);
  const reorder = useRailReorder(props.tabs, props.onMoveTab);

  useEffect(() => subscribeTabDecorationUpdates(() => setDecorationVersion((version) => version + 1)), []);
  useEffect(() => {
    // Chromium can return a promise here. React reserves the effect result for cleanup.
    activeRow.current?.scrollIntoView({block: 'nearest'});
  }, [activeUid]);

  return (
    <nav
      ref={reorder.railRef}
      className={styles.rail}
      aria-label="Tabs"
      data-velocetty-vertical-tabs=""
      style={{backgroundColor: props.backgroundColor, borderColor: props.borderColor}}
      onDoubleClick={(event) => event.stopPropagation()}
    >
      {props.customChildrenBefore}
      <ul ref={reorder.rowsRef} className={styles.rows}>
        {props.tabs.map((tab, index) => (
          <RailRow
            key={tab.uid}
            tab={tab}
            index={index}
            parentProps={props}
            activeRow={activeRow}
            reorder={reorder}
            drag={reorder.drag}
          />
        ))}
      </ul>
      {props.customChildren}
      <output className={styles.announcement} aria-live="polite">
        {reorder.announcement}
      </output>
      <div className={styles.newTab}>
        <NewTabButton {...props} tabsVisible />
      </div>
    </nav>
  );
}
