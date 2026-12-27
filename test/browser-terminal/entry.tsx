/** @file Development-only browser entry for the two-session terminal fixture. */
import React, {useEffect, useRef, useState} from 'react';
import {createRoot} from 'react-dom/client';
import {Terminal} from '@xterm/xterm';
import {FitAddon} from '@xterm/addon-fit';
import {WebglAddon} from '@xterm/addon-webgl';
import '@xterm/xterm/css/xterm.css';
import {config} from '../../app/config/config-default.json';
import * as styles from '../../lib/components/term.module.css';
import type {BrowserTerminalHost} from '../../lib/transport';
import {replayHost} from './replay';
import {forwardInput} from './input';
import {connectHost} from './service/client';

const terminals = new Map<string, Terminal>();
const grants = globalThis.fixtureGrants;
globalThis.fixtureGrants = undefined;
let host: BrowserTerminalHost;
function selectRenderer(term: Terminal, element: HTMLElement, session: string) {
  const report = (renderer: string) => {
    element.dataset.renderer = renderer;
    console.info(`Terminal fixture ${session} ${renderer}`);
  };
  report('DOM');
  if (new URLSearchParams(location.search).get('renderer') !== 'webgl') return;
  const addon = new WebglAddon();
  const fallback = () => {
    addon.dispose();
    report('DOM (WebGL unavailable)');
  };
  addon.onContextLoss(fallback);
  try {
    term.loadAddon(addon);
    report('WebGL');
  } catch {
    fallback();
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
  selectRenderer(term, element, session);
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
    if (active) forwardInput(port, session, text);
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

function usePaneFocus(session: string, layout: string) {
  // Wait until the selected pane is visible. Resizing or splitting must not take focus.
  useEffect(() => {
    if (layout === session) terminals.get(session)?.focus();
  }, [layout, session]);
}

function Pane({session, layout}: Readonly<{session: string; layout: string}>) {
  const element = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (element.current) return mount(element.current, session, host);
  }, [session]);
  usePaneFocus(session, layout);
  return (
    <section
      aria-label={session}
      className={styles.termWrapper}
      style={{
        position: 'absolute',
        inset: '48px 0 0',
        padding: config.padding,
        left: layout === 'Split' && session === 'B' ? '50%' : 0,
        right: layout === 'Split' && session === 'A' ? '50%' : 0,
        visibility: layout === 'Split' || layout === session ? 'visible' : 'hidden'
      }}
    >
      <div className={styles.termFit} ref={element} />
    </section>
  );
}

function Fixture() {
  const [current, select] = useState('A');
  function activate(session: string) {
    // Re-selecting the active pane moves focus to its button without changing the layout.
    if (current === session) terminals.get(session)?.focus();
    else select(session);
  }
  return (
    <>
      {['A', 'B'].map((session) => (
        <React.Fragment key={session}>
          <button type="button" aria-pressed={session === current} onClick={() => activate(session)}>
            {session}
          </button>
          <Pane session={session} layout={current} />
        </React.Fragment>
      ))}
      <button type="button" aria-pressed={current === 'Split'} onClick={() => select('Split')}>
        Split
      </button>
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
