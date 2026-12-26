/**
 * @file Mount the two-session xterm comparison fixture.
 *
 * This entry creates one terminal per pane, selects WebGL when supported and
 * enabled, and otherwise loads the configured fallback. It uses `connectSession`
 * from `session.ts` with `replayHost` from `replay.ts`. `build.ts` bundles it as
 * the static fixture entrypoint; it does not change the production Electron
 * entry. The `fixtureTerminals` global below is an e2e probe used by `check.ts`.
 */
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
import {connectHost} from './service/client';

type FixtureProbe = Readonly<{terminals: Map<string, Terminal>}>;

const grants = globalThis.fixtureGrants;
globalThis.fixtureGrants = undefined;
let host: BrowserTerminalHost;
function selectRenderer(term: Terminal, element: HTMLElement) {
  if (config.webGLRenderer && document.createElement('canvas').getContext('webgl2')) {
    term.loadAddon(new WebglAddon());
    element.dataset.renderer = 'WebGL';
  } else {
    element.dataset.renderer = selectFallback(term);
  }
}

function mount(element: HTMLElement, session: string, port: BrowserTerminalHost, probe: FixtureProbe) {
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
  probe.terminals.set(session, term);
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
      probe.terminals.delete(session);
      term.dispose();
    }
  };
}

function Pane({probe, session, selected}: Readonly<{probe: FixtureProbe; session: string; selected: boolean}>) {
  const element = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (element.current) return mount(element.current, session, host, probe);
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

function Fixture({probe}: Readonly<{probe: FixtureProbe}>) {
  const [current, select] = useState('A');
  return (
    <>
      {['A', 'B'].map((session) => (
        <React.Fragment key={session}>
          <button type="button" aria-pressed={session === current} onClick={() => select(session)}>
            {session}
          </button>
          <Pane probe={probe} session={session} selected={session === current} />
        </React.Fragment>
      ))}
    </>
  );
}

const root = document.querySelector('#root');
if (!root) throw new Error('Missing fixture root');
const probe: FixtureProbe = {terminals: new Map<string, Terminal>()};
Object.defineProperty(globalThis, 'fixtureTerminals', {value: probe.terminals});
async function renderFixture(container: Element) {
  host = grants ? await connectHost(grants) : replayHost();
  createRoot(container).render(<Fixture probe={probe} />);
}
document.addEventListener('DOMContentLoaded', () => void renderFixture(root), {once: true});
