/**
 * @file Routes the main menu's Select All request to the active terminal.
 *
 * Edit → Select All arrives on the transport rather than through a command, so
 * it needs its own guard: while the settings tab owns input the listener is
 * not subscribed, and the hidden terminal's selection cannot change.
 */
import {useEffect, useRef} from 'react';

import {transport} from '../transport';

/**
 * Subscribes the terminal's Select All to the transport while it is active.
 *
 * @param isSettingsSurfaceActive - Whether the settings tab owns input.
 * @param onSelectAll - Selects all text in the terminal view.
 */
export const useTermSelectAll = (isSettingsSurfaceActive: boolean, onSelectAll: () => void): void => {
  const onSelectAllRef = useRef(onSelectAll);
  onSelectAllRef.current = onSelectAll;
  useEffect(() => {
    if (isSettingsSurfaceActive) {
      return;
    }
    const handler = () => onSelectAllRef.current();
    transport.on('term selectAll', handler);
    return () => {
      transport.off('term selectAll', handler);
    };
  }, [isSettingsSurfaceActive]);
};
