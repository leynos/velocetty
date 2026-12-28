/**
 * @file Drive the visible, soak and recovery passes selected by run.ts.
 * Own the PTY probe lifetime across setup, measurement and evidence failures.
 */
import {runBorder} from './border';
import {afterFailure, type LaunchSettings} from './replay-profile';
import {
  type VisiblePorts,
  captureAndVerifyVisiblePass,
  runVisibleControls,
  readDisplay,
  retainAndVerifyEnvironment,
  finishVisible
} from './replay-visible';
import {runSoak} from './replay-soak';
import type {RecoveryMode} from './surfaces';
import type {ElectronApplication, Page} from 'playwright';
import type {replayEvidence} from './run-evidence';

import type {PtyFiles} from './pty-files';
import type {PtyCommands} from './pty';
import type {CheckpointPassSteps} from './replay-checkpoints';

export type ReplayCommands = Readonly<{
  prepare: PtyCommands['prepare'];
  resetProbe: typeof import('./probe').resetProbe;
  recovery: typeof import('./recovery').recovery;
}>;
export type SoakPorts = CheckpointPassSteps &
  Readonly<{
    verify: typeof import('./compare').verify;
    assertFinalSentinel: typeof import('./compare').assertFinalSentinel;
  }>;

export type Observers = {
  visible: (samples: Awaited<ReturnType<typeof import('./replay-checkpoints').deliverAndRetainPass>>) => void;
  recovery: (report: {mode: RecoveryMode; latency: number | null; after: {cursor: unknown}}) => void;
};
export type ReplaySurface = {
  commands: Pick<ReplayCommands, 'prepare'>;
  app: ElectronApplication;
  page: Page;
  home: string;
  trace: Buffer;
  now: () => number;
  rendererUtilsPath: string;
  lang: string;
  ptyFiles: PtyFiles;
};

export type Session = ReplaySurface & {
  visible: VisiblePorts;
  soak: CheckpointPassSteps;
  dependencies: Readonly<{xterm: string; nodePty: string; electronMksnapshot: string}>;
};
export type SoakSession = Session & {commands: Pick<ReplayCommands, 'prepare' | 'resetProbe'>; soak: SoakPorts};
type RecoverySession = ReplaySurface & {commands: Pick<ReplayCommands, 'prepare' | 'recovery'>; destination: string};
type Evidence = ReturnType<typeof replayEvidence>;
export type Pass = {
  border: {passes: number; backend: string | undefined};
  session: Session;
  evidence: Evidence;
  soakDurationMs: number;
  onVisible: Observers['visible'];
};

export type Pass = {session: Session; evidence: Evidence; onVisible: Observers['visible']};
export type SoakPass = Pass & {session: SoakSession; soakDurationMs: number};
export type BorderPass = {
  session: ReplaySurface & {destination: string};
  border: Readonly<{passes: number; backend: LaunchSettings['backend']}>;
};
async function withInstalledProbe<T>(
  session: ReplaySurface,
  size: Session['visible']['references']['fixture']['geometry'] | null,
  work: () => Promise<T>
) {
  const uninstall = await session.commands.prepare(session.page, session.home, size, session.ptyFiles);
  let value: T;
  try {
    value = await work();
  } catch (error) {
    await afterFailure('uninstall probe', uninstall);
    throw error;
  }
  await uninstall();
  return value;
}

async function prepareEnvironment({session, evidence}: Pass) {
  const display = await readDisplay(session);
  const fonts = await session.visible.commands.fonts(session.page);
  await retainAndVerifyEnvironment({...display, fonts}, session.visible.references.visualEnvironment, evidence);
  return fonts;
}

async function finishPass(pass: Pass, fonts: Awaited<ReturnType<typeof prepareEnvironment>>) {
  const report = await captureAndVerifyVisiblePass(pass);
  const controls = await runVisibleControls(pass.session);
  await finishVisible(pass, report, fonts, controls);
}

async function runVisible(pass: Pass) {
  return withInstalledProbe(pass.session, pass.session.visible.references.fixture.geometry, async () => {
    const fonts = await prepareEnvironment(pass);
    await finishPass(pass, fonts);
  });
}

async function runRepeated(pass: SoakPass) {
  return withInstalledProbe(pass.session, pass.session.visible.references.fixture.geometry, async () => {
    const fonts = await prepareEnvironment(pass);
    await runSoak(pass);
    await pass.session.commands.resetProbe(pass.session.page);
    await finishPass(pass, fonts);
  });
}

export const replayPasses = {
  border({session, border}: BorderPass) {
    return withInstalledProbe(session, null, () =>
      runBorder(session.page, session.destination, border.passes, border.backend)
    );
  },
  visible: runVisible,
  soak: runRepeated,
  recover(session: RecoverySession, mode: RecoveryMode): Promise<Parameters<Observers['recovery']>[0]> {
    const {commands, ...input} = session;
    return withInstalledProbe(session, null, () => commands.recovery({...input, mode}));
  }
};
