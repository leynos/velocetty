/** @file Renders window chrome and the configured horizontal or vertical tab strip. */
import type React from 'react';
import {forwardRef, useState} from 'react';

import type {HeaderProps, TabsProps} from '../../typings/hyper';
import {sharesTerminalTitleRow} from '../selectors/tab-strip';
import {decorate, getTabsProps} from '../utils/plugins';

import {HeaderWindowChrome} from './header-window-chrome';
import Tabs_ from './tabs';
import {VerticalTabsRail} from '../bundled-plugins/velocetty-vertical-tabs/rail';
import * as styles from './header.module.css';

const Tabs = decorate(Tabs_, 'Tabs');
const VerticalTabs = decorate(VerticalTabsRail, 'Tabs', {cacheKey: 'VerticalTabs'});

/** Chooses the one strip mounted for this window. */
const renderTabStrip = (isVertical: boolean, props: TabsProps, onMoveTab: HeaderProps['onMoveTab']) =>
  isVertical ? <VerticalTabs {...props} onMoveTab={onMoveTab} /> : <Tabs {...props} />;

/** Returns the control side when a horizontal strip can share its title row. */
const sharedTitleRow = (props: HeaderProps): 'left' | 'right' | undefined => {
  if (props.verticalTabs || !sharesTerminalTitleRow(props.tabs, props.isMac)) return undefined;
  return props.showWindowControls === 'left' ? 'left' : 'right';
};

const Header = forwardRef(function Header(props: HeaderProps, ref: React.ForwardedRef<HTMLElement>) {
  const [headerMouseDownWindowX, setHeaderMouseDownWindowX] = useState<number>(0);
  const [headerMouseDownWindowY, setHeaderMouseDownWindowY] = useState<number>(0);

  const onChangeIntent = (active: string) => {
    // Ignore a click caused by dragging the title bar to move the window.
    if (window.screenX !== headerMouseDownWindowX || window.screenY !== headerMouseDownWindowY) return;
    props.onChangeTab(active);
  };

  const handleHeaderMouseDown = () => {
    // Keep the terminal focused while a title-bar drag is being classified.
    setHeaderMouseDownWindowX(window.screenX);
    setHeaderMouseDownWindowY(window.screenY);
  };

  const handleMaximizeClick = () => {
    if (props.maximized) props.unmaximize();
    else props.maximize();
  };

  const sharedRow = sharedTitleRow(props);
  const tabsProps = getTabsProps(props, {
    tabs: props.tabs,
    borderColor: props.borderColor,
    backgroundColor: props.backgroundColor,
    onClose: props.onCloseTab,
    onChange: props.verticalTabs ? props.onChangeTab : onChangeIntent,
    fullScreen: props.fullScreen,
    defaultProfile: props.defaultProfile,
    profiles: props.profiles.asMutable({deep: true}),
    openNewTab: props.openNewTab
  });

  return (
    <header
      className={`${styles.headerHeader} ${props.isMac ? styles.headerHeaderRounded : ''}`}
      data-shared-row={sharedRow}
      onMouseDown={handleHeaderMouseDown}
      onMouseUp={() => globalThis.focusActiveTerm?.()}
      onDoubleClick={handleMaximizeClick}
      ref={ref}
    >
      {!props.isMac && <HeaderWindowChrome props={props} hideTitle={sharedRow !== undefined} />}
      {props.customChildrenBefore}
      {renderTabStrip(props.verticalTabs, tabsProps, props.onMoveTab)}
      {props.customChildren}
    </header>
  );
});

Header.displayName = 'Header';

export default Header;
