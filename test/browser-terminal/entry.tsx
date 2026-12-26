/** @file Development-only browser entry for the two-session terminal fixture. */
import React, {useEffect, useRef, useState} from 'react';
import {createRoot} from 'react-dom/client';
import {Terminal} from 'xterm';
import {CanvasAddon} from 'xterm-addon-canvas';
import {FitAddon} from 'xterm-addon-fit';
import {WebglAddon} from 'xterm-addon-webgl';
import 'xterm/css/xterm.css';
import {config} from '../../app/config/config-default.json';
import * as styles from '../../lib/components/term.module.css';
import type {BrowserTerminalHost} from '../../lib/transport';
import {replayHost} from './replay';
import {connectHost} from './service/client';

const terminals = new Map<string, Terminal>();
const grants = globalThis.fixtureGrants;
globalThis.fixtureGrants = undefined;
let host: BrowserTerminalHost;
function selectRenderer(term: Terminal, element: HTMLElement) {
  if (config.webGLRenderer && document.createElement('canvas').getContext('webgl2')) {
    term.loadAddon(new WebglAddon());
    element.dataset.renderer = 'WebGL';
  } else {
    term.loadAddon(new CanvasAddon());
    element.dataset.renderer = 'Canvas';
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
  let active = true;
  const unsubscribe = port.subscribe((event) => {
    if (event.session !== session) return;
    if (event.type === 'exit') {
      active = false;
      term.options.disableStdin = true;
      return;
    }
    term.write(event.bytes, () => {
      if (active) port.send({type: 'credit', session, bytes: event.bytes.length});
    });
  });
  port.send({type: 'open', session, size: {cols: term.cols, rows: term.rows}});
  term.onData((text) => {
    if (active) port.send({type: 'input', session, bytes: new TextEncoder().encode(text)});
  });
  term.onResize((size) => {
    if (active) port.send({type: 'resize', session, size});
  });
  const observer = new ResizeObserver(() => {
    if (element.clientWidth) fit.fit();
  });
  observer.observe(element);
  return () => {
    observer.disconnect();
    unsubscribe();
    if (active) port.send({type: 'close', session});
    active = false;
    terminals.delete(session);
    term.dispose();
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
async function renderFixture(container: Element) {
  host = grants ? await connectHost(grants) : replayHost();
  createRoot(container).render(<Fixture />);
}
document.addEventListener('DOMContentLoaded', () => void renderFixture(root), {once: true});
