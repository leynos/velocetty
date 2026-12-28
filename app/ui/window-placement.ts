/** @file Read desktop and saved geometry when placing a new native window. */
import type {configOptions} from '@shared/types/config';
import {app, BrowserWindow, screen, type BrowserWindowConstructorOptions} from 'electron';
import * as config from '../config';
import * as windowUtils from '../utils/window-utils';

export type WindowPlacement = Readonly<{size?: [number, number]; position?: [number, number]}>;

/** Places a new window beside the focused window when the requested bounds fit. */
export function createWindowBounds(options: WindowPlacement, cfg: configOptions): BrowserWindowConstructorOptions {
  const winSet = config.getWin();
  let [startX, startY] = winSet.position;
  const [width, height] = options.size ?? cfg.windowSize ?? winSet.size;
  const focusedWindow = BrowserWindow.getFocusedWindow() || app.getLastFocusedWindow();

  if (options.position !== undefined) {
    [startX, startY] = options.position;
  } else if (focusedWindow) {
    const points = focusedWindow.getPosition();
    const currentScreen = screen.getDisplayNearestPoint({x: points[0], y: points[1]});
    const biggestX = points[0] + 100 + width - currentScreen.bounds.x;
    const biggestY = points[1] + 100 + height - currentScreen.bounds.y;
    startX = biggestX > currentScreen.size.width ? 50 : points[0] + 34;
    startY = biggestY > currentScreen.size.height ? 50 : points[1] + 34;
  }

  if (!windowUtils.positionIsValid([startX, startY])) {
    [startX, startY] = config.windowDefaults.windowPosition;
  }
  return {width, height, x: startX, y: startY};
}
