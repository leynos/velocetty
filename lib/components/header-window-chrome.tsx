/** @file Window title, hamburger menu, and platform window controls. */
import type React from 'react';

import type {HeaderProps} from '../../typings/hyper';
import {orderWindowControlButtons, stopDoubleClickPropagation} from './header-controls';
import * as styles from './header.module.css';

type WindowControlButton = {
  key: string;
  ariaLabel: string;
  href: string;
  onClick: () => void;
  className: string;
};

const windowHeaderConfig = (props: HeaderProps) => {
  // macOS always uses the native title bar and window controls.
  if (props.isMac) return {hambMenu: false, winCtrls: false};
  return {
    hambMenu: props.showHamburgerMenu === '' ? true : props.showHamburgerMenu,
    winCtrls: props.showWindowControls === '' ? true : props.showWindowControls
  };
};

const windowTitle = (props: HeaderProps) =>
  props.tabs.length === 1 && props.tabs[0].title ? props.tabs[0].title : 'Hyper';

const windowButtons = (props: HeaderProps): [WindowControlButton, WindowControlButton, WindowControlButton] => [
  {
    key: 'minimize',
    ariaLabel: props.minimizeWindowAria,
    href: './renderer/assets/icons.svg#minimize-window',
    onClick: props.minimize,
    className: styles.headerShapeButton
  },
  {
    key: 'maximize',
    ariaLabel: props.maximized ? props.restoreWindowAria : props.maximizeWindowAria,
    href: props.maximized
      ? './renderer/assets/icons.svg#restore-window'
      : './renderer/assets/icons.svg#maximize-window',
    onClick: props.maximized ? props.unmaximize : props.maximize,
    className: styles.headerShapeButton
  },
  {
    key: 'close',
    ariaLabel: props.closeWindowAria,
    href: './renderer/assets/icons.svg#close-window',
    onClick: props.close,
    className: `${styles.headerShapeButton} ${styles.headerCloseWindow}`
  }
];

const openHamburgerMenu = (event: React.MouseEvent, props: HeaderProps) => {
  const {right, bottom} = event.currentTarget.getBoundingClientRect();
  props.openHamburgerMenu({x: right - 15, y: bottom - 12});
};

/** Renders the native-looking window chrome outside the tab strip. */
export const HeaderWindowChrome = ({props, hideTitle = false}: {props: HeaderProps; hideTitle?: boolean}) => {
  const {hambMenu, winCtrls} = windowHeaderConfig(props);
  const left = winCtrls === 'left';
  const buttons = orderWindowControlButtons(windowButtons(props), left);

  return (
    <div
      className={`${styles.headerWindowHeader} ${props.tabs.length > 1 ? styles.headerWindowHeaderWithBorder : ''}`}
      style={{borderColor: props.borderColor}}
    >
      {hambMenu && (
        <button
          type="button"
          className={`${styles.headerShapeButton} ${left ? styles.headerHamburgerMenuRight : styles.headerHamburgerMenuLeft}`}
          onClick={(event) => openHamburgerMenu(event, props)}
          onDoubleClick={stopDoubleClickPropagation}
          aria-label={props.openMenuAria}
        >
          <svg className={styles.headerShape}>
            <use xlinkHref="./renderer/assets/icons.svg#hamburger-menu" />
          </svg>
        </button>
      )}
      {!hideTitle && <span className={styles.headerAppTitle}>{windowTitle(props)}</span>}
      {winCtrls && (
        <div className={`${styles.headerWindowControls} ${left ? styles.headerWindowControlsLeft : ''}`}>
          {buttons.map((button) => (
            <button
              key={button.key}
              type="button"
              className={button.className}
              onClick={button.onClick}
              onDoubleClick={stopDoubleClickPropagation}
              aria-label={button.ariaLabel}
            >
              <svg className={styles.headerShape}>
                <use xlinkHref={button.href} />
              </svg>
            </button>
          ))}
        </div>
      )}
    </div>
  );
};
