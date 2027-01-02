/** @file Container component managing multiple terminal groups and sessions. */

import React from 'react';

import {CURSOR_STYLE_CONFIG_KEY} from '@shared/types/config';
import type {TermsProps, HyperDispatch} from '../../typings/hyper';
import {registerCommandHandlers} from '../command-registry';
import {CommandDispatcherContext} from '../command-dispatch/inbound/command-dispatcher-provider';
import {unavailablePluginCommandApi, type PluginCommandApi} from '../command-dispatch/inbound/plugin-api';
import {ObjectTypedKeys} from '../utils/object';
import {decorate, getTermGroupProps} from '../utils/plugins';

import type Term from './term';
import TermGroup_ from './term-group';
import * as styles from './terms.module.css';

const {
  termsTermGroup: termsTermGroupClass,
  termsTermGroupActive: termsTermGroupActiveClass,
  termsTerms: termsTermsClass,
  termsTermsNotShifted: termsTermsNotShiftedClass,
  termsTermsShifted: termsTermsShiftedClass
} = styles;

const TermGroup = decorate(TermGroup_, 'TermGroup');

const isMac = /Mac/.test(navigator.userAgent);

export default class Terms extends React.Component<React.PropsWithChildren<TermsProps>> {
  static override contextType = CommandDispatcherContext;
  declare context: React.ContextType<typeof CommandDispatcherContext>;

  terms: Record<string, Term>;
  registerCommands: (cmds: Record<string, (e: unknown, dispatch: HyperDispatch) => void>) => void;
  /**
   * Runs a command on the plugin's behalf.
   *
   * The facade fixes `source: 'plugin'`, so a plugin cannot claim to be a
   * keybinding or a UI control.
   */
  invokeCommand: PluginCommandApi;
  constructor(props: TermsProps, context: React.ContextType<typeof CommandDispatcherContext>) {
    super(props, context);
    this.terms = {};
    this.registerCommands = registerCommandHandlers;
    this.invokeCommand = context?.invokeCommand ?? unavailablePluginCommandApi;
    props.ref_(this);
  }

  override shouldComponentUpdate(nextProps: TermsProps & {children: any}) {
    return (
      ObjectTypedKeys(nextProps).some((i) => i !== 'write' && this.props[i] !== nextProps[i]) ||
      ObjectTypedKeys(this.props).some((i) => i !== 'write' && this.props[i] !== nextProps[i])
    );
  }

  onRef = (uid: string, term: Term | null) => {
    if (term) {
      this.terms[uid] = term;
    }
  };

  // A session is registered only once its `TermGroup` mounts and reports its
  // `Term` through `onRef`, so both lookups can miss: the active session may
  // have no rendered term yet, and an unknown uid may never have one at all.
  // Callers are expected to handle the absence rather than assume a hit.
  getTermByUid(uid: string): Term | undefined {
    return this.terms[uid];
  }

  getActiveTerm(): Term | undefined {
    return this.props.activeSession ? this.getTermByUid(this.props.activeSession) : undefined;
  }

  onTerminal(uid: string, term: Term) {
    this.terms[uid] = term;
  }

  override componentDidMount() {
    globalThis.addEventListener('contextmenu', () => {
      const selection = globalThis.getSelection()?.toString() ?? '';
      const activeTerm = this.getActiveTerm();
      if (!activeTerm) {
        return;
      }
      this.props.onContextMenu(activeTerm.props.uid, selection);
    });
  }

  override componentDidUpdate(prevProps: TermsProps) {
    for (const uid in prevProps.sessions) {
      if (!this.props.sessions[uid]) {
        this.terms[uid]?.term.dispose();
        delete this.terms[uid];
      }
    }
  }

  override componentWillUnmount() {
    this.props.ref_(null);
  }

  override render() {
    const shift = !isMac && this.props.termGroups.length > 1;
    const scrollbarStyle: React.CSSProperties & {'--scrollbar-thumb': string} = {
      '--scrollbar-thumb': this.props.borderColor
    };
    return (
      <div
        className={`${termsTermsClass} ${shift ? termsTermsShiftedClass : termsTermsNotShiftedClass}`}
        style={scrollbarStyle}
      >
        {this.props.customChildrenBefore}
        {this.props.termGroups.map((termGroup) => {
          const {uid} = termGroup;
          const isActive = uid === this.props.activeRootGroup;
          const props = getTermGroupProps(uid, this.props, {
            termGroup,
            terms: this.terms,
            activeSession: this.props.activeSession,
            sessions: this.props.sessions,
            scrollback: this.props.scrollback,
            backgroundColor: this.props.backgroundColor,
            foregroundColor: this.props.foregroundColor,
            borderColor: this.props.borderColor,
            selectionColor: this.props.selectionColor,
            colors: this.props.colors,
            [CURSOR_STYLE_CONFIG_KEY]: this.props.cursorShape,
            cursorBlink: this.props.cursorBlink,
            cursorColor: this.props.cursorColor,
            cursorAccentColor: this.props.cursorAccentColor,
            fontSize: this.props.fontSize,
            fontFamily: this.props.fontFamily,
            uiFontFamily: this.props.uiFontFamily,
            fontWeight: this.props.fontWeight,
            fontWeightBold: this.props.fontWeightBold,
            lineHeight: this.props.lineHeight,
            letterSpacing: this.props.letterSpacing,
            padding: this.props.padding,
            bell: this.props.bell,
            bellSoundURL: this.props.bellSoundURL,
            bellSound: this.props.bellSound,
            copyOnSelect: this.props.copyOnSelect,
            modifierKeys: this.props.modifierKeys,
            onActive: this.props.onActive,
            onResize: this.props.onResize,
            onTitle: this.props.onTitle,
            onData: this.props.onData,
            onOpenSearch: this.props.onOpenSearch,
            onCloseSearch: this.props.onCloseSearch,
            onContextMenu: this.props.onContextMenu,
            quickEdit: this.props.quickEdit,
            webGLRenderer: this.props.webGLRenderer,
            webGLRendererMaxContexts: this.props.webGLRendererMaxContexts,
            webLinksActivationKey: this.props.webLinksActivationKey,
            macOptionSelectionMode: this.props.macOptionSelectionMode,
            disableLigatures: this.props.disableLigatures,
            screenReaderMode: this.props.screenReaderMode,
            windowsPty: this.props.windowsPty,
            imageSupport: this.props.imageSupport,
            isActiveRootGroup: isActive,
            isSettingsSurfaceActive: this.props.isSettingsSurfaceActive,
            parentProps: this.props
          });

          return (
            <div key={`d${uid}`} className={`${termsTermGroupClass} ${isActive ? termsTermGroupActiveClass : ''}`}>
              <TermGroup key={uid} ref_={this.onRef} {...props} />
            </div>
          );
        })}
        {this.props.customChildren}
      </div>
    );
  }
}
