/**
 * @file Restores terminal focus when the settings tab stops owning input.
 *
 * Returning from settings puts focus back on the terminal's active session
 * explicitly: the terminal stayed mounted and keeps its session, but the
 * browser does not focus it for us.
 */
import {useEffect, useRef} from 'react';

/**
 * Focuses the active terminal session whenever settings becomes inactive.
 *
 * @param isSettingsSurfaceActive - Whether the settings tab owns input.
 * @param activeSession - The session to focus on return.
 * @param focusActive - Focuses the terminal view for a session, or the active one.
 */
export const useSettingsReturnFocus = (
  isSettingsSurfaceActive: boolean,
  activeSession: string | null,
  focusActive: (uid?: string | null) => void
): void => {
  const latestFocus = useRef({activeSession, focusActive});
  latestFocus.current = {activeSession, focusActive};
  useEffect(() => {
    if (!isSettingsSurfaceActive) {
      const {activeSession: session, focusActive: focus} = latestFocus.current;
      focus(session);
    }
  }, [isSettingsSurfaceActive]);
};
