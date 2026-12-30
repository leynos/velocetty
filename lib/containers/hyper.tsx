/**
 * @file Container for the Hyper window UI.
 * Responsible for wiring keybindings, focus management, and RPC-driven
 * actions
 * while rendering the header, terms, and notification surfaces for the app.
 * Used as the top-level React container in the renderer window.
 */
import type React from 'react';
import {forwardRef, useEffect, useRef} from 'react';

import stylis from 'stylis';

import type {HyperState, HyperProps} from '../../typings/hyper';
import type Terms from '../components/terms';
import {useDispatcherBundle} from '../command-dispatch/inbound/command-dispatcher-provider';
import {useDispatcherKeybindings} from './use-dispatcher-keybindings';
import {useSettingsReturnFocus} from './use-settings-return-focus';
import {useTermSelectAll} from './use-term-select-all';
import {connect} from '../utils/plugins';

import {HeaderContainer} from './header';
import NotificationsContainer from './notifications';
import SettingsContainer from './settings';
import TermsContainer from './terms';
import * as styles from './hyper.module.css';

const isMac = /Mac/.test(navigator.userAgent);

/** Keeps chrome layout choices out of terminal focus and lifecycle handling. */
const hyperMainClass = ({verticalTabs, isMac, fullScreen}: Pick<HyperProps, 'verticalTabs' | 'isMac' | 'fullScreen'>) =>
  [styles.hyperMain, verticalTabs && styles.verticalTabs, isMac && styles.hyperMainRounded, fullScreen && 'fullScreen']
    .filter(Boolean)
    .join(' ');

type HyperSurfacesProps = Pick<HyperProps, 'isSettingsOpen' | 'isSettingsSurfaceActive'> & {
  onTermsRef: (terms: Terms | null) => void;
};

/** Holds both surfaces in one stable box as the rail changes its width. */
const HyperSurfaces = ({isSettingsOpen, isSettingsSurfaceActive, onTermsRef}: HyperSurfacesProps) => (
  <div className={styles.surfaceHost} data-velocetty-surface-host="">
    <div
      className={`${styles.surfaceLayer} ${isSettingsSurfaceActive ? styles.surfaceLayerOffscreen : ''}`}
      inert={isSettingsSurfaceActive}
    >
      <TermsContainer ref_={onTermsRef} />
    </div>
    {isSettingsOpen && (
      <div
        className={`${styles.surfaceLayer} ${isSettingsSurfaceActive ? '' : styles.surfaceLayerOffscreen}`}
        inert={!isSettingsSurfaceActive}
      >
        <SettingsContainer isActive={isSettingsSurfaceActive} />
      </div>
    )}
  </div>
);

const Hyper = forwardRef(function Hyper(props: HyperProps, ref: React.ForwardedRef<HTMLDivElement>) {
  const terms = useRef<Terms | null>(null);
  const bundle = useDispatcherBundle();
  useDispatcherKeybindings(bundle, props.lastConfigUpdate);

  const handleFocusActive = (uid?: string | null) => {
    const term = uid && terms.current?.getTermByUid(uid);
    if (term) {
      term.focus();
    }
  };
  useEffect(() => {
    handleFocusActive(props.activeSession);
  }, [props.activeSession]);

  const handleSelectAll = () => {
    const term = terms.current?.getActiveTerm();
    if (term) {
      term.selectAll();
    }
  };
  useSettingsReturnFocus(props.isSettingsSurfaceActive, props.activeSession, handleFocusActive);
  useTermSelectAll(props.isSettingsSurfaceActive, handleSelectAll);

  const onTermsRef = (_terms: Terms | null) => {
    terms.current = _terms;
    globalThis.focusActiveTerm = (uid?: string) => {
      if (uid) {
        handleFocusActive(uid);
      } else {
        terms.current?.getActiveTerm()?.focus();
      }
    };
  };

  const {isMac: isMac_, customCSS, uiFontFamily, borderColor, maximized} = props;

  const borderWidth = isMac_ ? '' : `${maximized ? '0' : '1'}px`;
  stylis.set({prefix: false});
  return (
    <div id="hyper" ref={ref}>
      <div style={{fontFamily: uiFontFamily, borderColor, borderWidth}} className={hyperMainClass(props)}>
        <HeaderContainer />
        <HyperSurfaces
          isSettingsOpen={props.isSettingsOpen}
          isSettingsSurfaceActive={props.isSettingsSurfaceActive}
          onTermsRef={onTermsRef}
        />
        {props.customInnerChildren}
      </div>

      <NotificationsContainer />

      {props.customChildren}

      {/*
        Add custom CSS to Hyper.
        We add a scope to the customCSS so that it applies within the Hyper container.
      */}
      <style dangerouslySetInnerHTML={{__html: stylis('#hyper', customCSS)}} />
    </div>
  );
});

Hyper.displayName = 'Hyper';

const mapStateToProps = (state: HyperState) => {
  return {
    isMac,
    customCSS: state.ui.css,
    uiFontFamily: state.ui.uiFontFamily,
    borderColor: state.ui.borderColor,
    activeSession: state.sessions.activeUid,
    isSettingsSurfaceActive: state.settingsTab.isActive,
    isSettingsOpen: state.settingsTab.isOpen,
    backgroundColor: state.ui.backgroundColor,
    maximized: state.ui.maximized,
    fullScreen: state.ui.fullScreen,
    verticalTabs: state.ui.verticalTabs,
    lastConfigUpdate: state.ui._lastUpdate
  };
};

const mapDispatchToProps = () => ({});

const HyperContainer = connect(mapStateToProps, mapDispatchToProps, undefined, {forwardRef: true})(Hyper, 'Hyper');

export default HyperContainer;

export type HyperConnectedProps = ReturnType<typeof mapStateToProps>;
// weave: run 'weave explain lib/containers/hyper.tsx' for per-hunk detail, 'weave check' to verify your resolution
// weave: run 'weave explain lib/containers/hyper.tsx' for per-hunk detail, 'weave check' to verify your resolution
