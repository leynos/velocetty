/** @file Bundled vertical-tab fork, rendered through the host's Tabs props. */
import type {KeyboardEvent, MouseEvent, RefObject} from 'react';
import {forwardRef, useEffect, useRef, useState} from 'react';

import type {ITab, TabProps, TabsProps} from '../../../typings/hyper';
import {decorate, getTabProps, subscribeTabDecorationUpdates} from '../../utils/plugins';
import NewTabButton from '../../components/new-tab';
import * as styles from './rail.module.css';

type RailRowProps = {
  tab: ITab;
  index: number;
  parentProps: TabsProps;
  activeRow: RefObject<HTMLButtonElement | null>;
};

// A row also has a close button. Focus only the selection control.
const adjacentButton = (element: Element, isPrevious: boolean) => {
  const row = element.closest('li');
  const target = isPrevious ? row?.previousElementSibling : row?.nextElementSibling;
  return target?.querySelector<HTMLButtonElement>('[data-rail-select]');
};

const handleArrowKey = (
  event: KeyboardEvent,
  tabs: TabsProps['tabs'],
  index: number,
  onChange: TabsProps['onChange']
) => {
  if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
  event.preventDefault();
  const isPrevious = event.key === 'ArrowUp';
  const nextIndex = index + (isPrevious ? -1 : 1);
  if (nextIndex < 0 || nextIndex >= tabs.length) return;
  const button = adjacentButton(event.currentTarget, isPrevious);
  onChange(tabs[nextIndex].uid);
  button?.focus();
};

const handleMiddleClick = (event: MouseEvent, onClose: () => void) => {
  if (event.button !== 1) return;
  event.preventDefault();
  onClose();
};

const RailBadges = ({decoration}: {decoration: TabProps['tabDecoration']}) =>
  decoration?.badges?.map((badge, index) => {
    const label = badge.text ?? badge.icon ?? '';
    return (
      <span key={`${label}-${index}`} className={styles.badge} title={badge.tooltip}>
        {label}
      </span>
    );
  });

const RailLabel = ({props}: {props: TabProps}) => (
  <>
    <span className={styles.label}>
      <span className={styles.title}>{props.text}</span>
      {props.tabDecoration?.subtitle && <span className={styles.subtitle}>{props.tabDecoration.subtitle}</span>}
    </span>
    {props.hasActivity && <span className={styles.activity} role="img" aria-label="Activity" />}
    <RailBadges decoration={props.tabDecoration} />
  </>
);

const RailRow = ({tab, index, parentProps, activeRow}: RailRowProps) => {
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

  return <DecoratedRow {...decorated} index={index} activeRow={activeRow} parentProps={parentProps} />;
};

type RowControlProps = TabProps & Omit<RailRowProps, 'tab'>;

const RowControl = forwardRef<HTMLLIElement, RowControlProps>(function RowControl(
  {activeRow, parentProps, index, ...decorated},
  ref
) {
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: child buttons forward keyboard clicks to plug-ins.
    <li ref={ref} onClick={decorated.onClick} className={`${styles.row} ${decorated.isActive ? styles.active : ''}`}>
      {decorated.customChildrenBefore}
      <button
        type="button"
        data-rail-select=""
        ref={decorated.isActive ? activeRow : undefined}
        className={styles.select}
        aria-current={decorated.isActive ? 'page' : undefined}
        title={decorated.text}
        onClick={decorated.onSelect}
        onAuxClick={(event) => handleMiddleClick(event, decorated.onClose)}
        onKeyDown={(event) => handleArrowKey(event, parentProps.tabs, index, parentProps.onChange)}
      >
        <RailLabel props={decorated} />
      </button>
      <button
        type="button"
        className={styles.close}
        aria-label={`Close ${decorated.text}`}
        onClick={(event) => {
          event.stopPropagation();
          decorated.onClose();
        }}
      >
        ×
      </button>
      {decorated.customChildren}
    </li>
  );
});

const DecoratedRow = decorate(RowControl, 'Tab', {cacheKey: 'VerticalTab'});

/**
 * Shows one scrollable tab rail without remounting any terminal surface.
 *
 * @example
 * <VerticalTabsRail {...tabsProps} /> // one rail and no horizontal strip
 */
export const VerticalTabsRail = forwardRef<HTMLElement, TabsProps>(function VerticalTabsRail(props, ref) {
  const activeUid = props.tabs.find((tab) => tab.isActive)?.uid;
  const activeRow = useRef<HTMLButtonElement | null>(null);
  const [, setDecorationVersion] = useState(0);

  useEffect(() => subscribeTabDecorationUpdates(() => setDecorationVersion((version) => version + 1)), []);
  useEffect(() => {
    // Chromium can return a promise here. React reserves the effect result for cleanup.
    activeRow.current?.scrollIntoView({block: 'nearest'});
  }, [activeUid]);

  return (
    <nav
      ref={ref}
      className={styles.rail}
      aria-label="Tabs"
      data-velocetty-vertical-tabs=""
      style={{backgroundColor: props.backgroundColor, borderColor: props.borderColor}}
      onDoubleClick={(event) => event.stopPropagation()}
    >
      {props.customChildrenBefore}
      <ul className={styles.rows}>
        {props.tabs.map((tab, index) => (
          <RailRow key={tab.uid} tab={tab} index={index} parentProps={props} activeRow={activeRow} />
        ))}
      </ul>
      {props.customChildren}
      <div className={styles.newTab}>
        <NewTabButton {...props} tabsVisible />
      </div>
    </nav>
  );
});
