/** @file Development-only browser entry for the two-session terminal fixture. */
import React, {useEffect, useRef, useState} from 'react';
import {createRoot} from 'react-dom/client';
import {Terminal} from 'xterm';
import {selectFallback} from './fallback';
import {FitAddon} from 'xterm-addon-fit';
import {WebglAddon} from 'xterm-addon-webgl';
import 'xterm/css/xterm.css';
import {config} from '../../app/config/config-default.json';
import * as styles from '../../lib/components/term.module.css';
import type {BrowserTerminalHost} from '../../lib/transport';
import {connectSession} from './session';
import {replayHost} from './replay';

const terminals = new Map<string, Terminal>();
const host = replayHost();
function selectRenderer(term: Terminal, element: HTMLElement) {
  if (config.webGLRenderer && document.createElement('canvas').getContext('webgl2')) {
    term.loadAddon(new WebglAddon());
    element.dataset.renderer = 'WebGL';
  } else {
    element.dataset.renderer = selectFallback(term);
  }
}

function mount(element: HTMLElement, session: string, port: BrowserTerminalHost) {
  const {fontSize, fontFamily, lineHeight, letterSpacing, scrollback, foregroundColor, backgroundColor} = config;
  const term = new Terminal({
    fontSize,
    fontFamily,
    lineHeight,
    letterSpacing,
    scrollback,
    theme: {foreground: foregroundColor, background: backgroundColor}
  });
  const fit = new FitAddon();
  term.loadAddon(fit);
  term.open(element);
  selectRenderer(term, element);
  term.attachCustomKeyEventHandler((event: KeyboardEvent & {catched?: boolean}) => !event.catched);
  fit.fit();
  terminals.set(session, term);
  const connection = connectSession(
    port,
    session,
    {cols: term.cols, rows: term.rows},
    {
      write: (bytes, done) => term.write(bytes, done),
      disableInput: () => {
        term.options.disableStdin = true;
      }
    }
  );
  term.onData(connection.input);
  term.onResize(connection.resize);
  const observer = new ResizeObserver(() => {
    if (element.clientWidth) fit.fit();
  });
  observer.observe(element);
  return () => {
    observer.disconnect();
    try {
      connection.close();
    } finally {
      terminals.delete(session);
      term.dispose();
    }
  };
}

function Pane({session, selected}: Readonly<{session: string; selected: boolean}>) {
  const element = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (element.current) return mount(element.current, session, host);
  }, [session]);
  return (
    <section
      aria-label={session}
      className={styles.termWrapper}
      style={{
        position: 'absolute',
        inset: '48px 0 0',
        padding: config.padding,
        visibility: selected ? 'visible' : 'hidden'
      }}
    >
      <div className={styles.termFit} ref={element} />
    </section>
  );
}

function Fixture() {
  const [current, select] = useState('A');
  return (
    <>
      {['A', 'B'].map((session) => (
        <React.Fragment key={session}>
          <button type="button" aria-pressed={session === current} onClick={() => select(session)}>
            {session}
          </button>
          <Pane session={session} selected={session === current} />
        </React.Fragment>
      ))}
    </>
  );
}

const root = document.querySelector('#root');
if (!root) throw new Error('Missing fixture root');
Object.defineProperty(globalThis, 'fixtureTerminals', {value: terminals});
createRoot(root).render(<Fixture />);
