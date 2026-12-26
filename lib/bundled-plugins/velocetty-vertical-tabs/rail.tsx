/** @file Bundled vertical-tab fork, rendered through the host's Tabs props. */
import {useEffect, useRef, useState} from 'react';

import type {TabsProps} from '../../../typings/hyper';
import {getTabProps, subscribeTabDecorationUpdates} from '../../utils/plugins';
import NewTabButton from '../../components/new-tab';
import * as styles from './rail.module.css';

/**
 * Shows one scrollable tab rail without remounting any terminal surface.
 *
 * @example
 * <VerticalTabsRail {...tabsProps} /> // one rail and no horizontal strip
 */
export function VerticalTabsRail(props: TabsProps) {
  const {tabs = [], onChange, onClose} = props;
  const activeUid = tabs.find((tab) => tab.isActive)?.uid;
  const activeRow = useRef<HTMLButtonElement | null>(null);
  const [, setDecorationVersion] = useState(0);

  useEffect(() => subscribeTabDecorationUpdates(() => setDecorationVersion((version) => version + 1)), []);
  useEffect(() => activeRow.current?.scrollIntoView({block: 'nearest'}), [activeUid]);

  const selectAdjacent = (index: number, offset: number) => {
    const nextIndex = index + offset;
    if (nextIndex >= 0 && nextIndex < tabs.length) onChange(tabs[nextIndex].uid);
  };

  return (
    <nav
      className={styles.rail}
      aria-label="Tabs"
      data-velocetty-vertical-tabs=""
      style={{backgroundColor: props.backgroundColor, borderColor: props.borderColor}}
      onDoubleClick={(event) => event.stopPropagation()}
    >
      <ul className={styles.rows}>
        {tabs.map((tab, index) => {
          const decorated = getTabProps({...tab, tabIndex: index}, props, {
            text: tab.title === '' ? 'Shell' : tab.title,
            isFirst: index === 0,
            isLast: index === tabs.length - 1,
            borderColor: props.borderColor,
            isActive: tab.isActive,
            hasActivity: tab.hasActivity,
            onSelect: () => onChange(tab.uid),
            onClose: () => onClose(tab.uid)
          });
          return (
            <li key={tab.uid} className={`${styles.row} ${decorated.isActive ? styles.active : ''}`}>
              <button
                type="button"
                ref={tab.isActive ? activeRow : undefined}
                className={styles.select}
                aria-current={decorated.isActive ? 'page' : undefined}
                title={decorated.text}
                onClick={decorated.onSelect}
                onAuxClick={(event) => {
                  if (event.button === 1) {
                    event.preventDefault();
                    decorated.onClose();
                  }
                }}
                onKeyDown={(event) => {
                  if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
                    event.preventDefault();
                    selectAdjacent(index, event.key === 'ArrowUp' ? -1 : 1);
                  }
                }}
              >
                <span className={styles.label}>
                  <span className={styles.title}>{decorated.text}</span>
                  {decorated.tabDecoration.subtitle && (
                    <span className={styles.subtitle}>{decorated.tabDecoration.subtitle}</span>
                  )}
                </span>
                {decorated.hasActivity && <span className={styles.activity} role="img" aria-label="Activity" />}
                {decorated.tabDecoration.badges?.map((badge, badgeIndex) => (
                  <span
                    key={`${badge.text ?? badge.icon ?? ''}-${badgeIndex}`}
                    className={styles.badge}
                    title={badge.tooltip}
                  >
                    {badge.text ?? badge.icon}
                  </span>
                ))}
              </button>
              <button
                type="button"
                className={styles.close}
                aria-label={`Close ${decorated.text}`}
                onClick={decorated.onClose}
              >
                ×
              </button>
            </li>
          );
        })}
      </ul>
      <div className={styles.newTab}>
        <NewTabButton {...props} tabsVisible />
      </div>
    </nav>
  );
}
