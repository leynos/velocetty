/** @file Renders the header UI with window controls, hamburger menu, and Tabs composition. */
import type React from 'react';
import {forwardRef, useState} from 'react';

import type {HeaderProps, TabsProps} from '../../typings/hyper';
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

const Header = forwardRef(function Header(props: HeaderProps, ref: React.ForwardedRef<HTMLElement>) {
  const [headerMouseDownWindowX, setHeaderMouseDownWindowX] = useState<number>(0);
  const [headerMouseDownWindowY, setHeaderMouseDownWindowY] = useState<number>(0);

  const onChangeIntent = (active: string) => {
    // we ignore clicks if they're a byproduct of a drag
    // motion to move the window
    if (window.screenX !== headerMouseDownWindowX || window.screenY !== headerMouseDownWindowY) {
      return;
    }

    props.onChangeTab(active);
  };

  const handleHeaderMouseDown = () => {
    // the hack of all hacks, this prevents the term
    // iframe from losing focus, for example, when
    // the user drags the nav around
    // Fixed by calling window.focusActiveTerm(), thus we can support drag tab
    // ev.preventDefault();

    // persist start positions of a potential drag motion
    // to differentiate dragging from clicking
    setHeaderMouseDownWindowX(window.screenX);
    setHeaderMouseDownWindowY(window.screenY);
  };

  const handleMaximizeClick = () => {
    if (props.maximized) {
      props.unmaximize();
    } else {
      props.maximize();
    }
  };

  const {isMac} = props;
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
      className={`${styles.headerHeader} ${isMac ? styles.headerHeaderRounded : ''}`}
      onMouseDown={handleHeaderMouseDown}
      onMouseUp={() => globalThis.focusActiveTerm?.()}
      onDoubleClick={handleMaximizeClick}
      ref={ref}
    >
      {!isMac && <HeaderWindowChrome props={props} />}
      {props.customChildrenBefore}
      {renderTabStrip(props.verticalTabs, tabsProps, props.onMoveTab)}
      {props.customChildren}
    </header>
  );
});

Header.displayName = 'Header';

export default Header;
