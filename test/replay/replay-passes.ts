/** @file Drive visible, repeated and recovery passes against a running Electron session. */
import {afterFailure} from './replay-profile';
import {
  type VisiblePorts,
  captureAndVerifyVisiblePass,
  runVisibleControls,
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

type ReplayCommands = Readonly<{
  prepare: PtyCommands['prepare'];
  resetProbe: typeof import('./probe').resetProbe;
  recovery: typeof import('./recovery').recovery;
}>;
type SoakPorts = CheckpointPassSteps &
  Readonly<{
    verify: typeof import('./compare').verify;
    assertFinalSentinel: typeof import('./compare').assertFinalSentinel;
  }>;

export type Observers = {
  visible: (samples: Awaited<ReturnType<typeof import('./replay-checkpoints').deliverAndRetainPass>>) => void;
  recovery: (report: {mode: RecoveryMode; latency: number | null; after: {cursor: unknown}}) => void;
};
export type Session = {
  visible: VisiblePorts;
  commands: ReplayCommands;
  soak: SoakPorts;
  dependencies: Readonly<{xterm: string; nodePty: string; electronMksnapshot: string}>;
  app: ElectronApplication;
  page: Page;
  home: string;
  trace: Buffer;
  now: () => number;
  destination: string;
  rendererUtilsPath: string;
  lang: string;
  ptyFiles: PtyFiles;
};

type Evidence = ReturnType<typeof replayEvidence>;

export type Pass = {session: Session; evidence: Evidence; soakDurationMs: number; onVisible: Observers['visible']};
async function withInstalledProbe<T>(
  session: Session,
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

async function runVisible(pass: Pass, soak: boolean) {
  return withInstalledProbe(pass.session, pass.session.visible.references.fixture.geometry, async () => {
    const fonts = await retainAndVerifyEnvironment(pass.session, pass.evidence);
    if (soak) {
      await runSoak(pass);
      await pass.session.commands.resetProbe(pass.session.page);
    }
    const report = await captureAndVerifyVisiblePass(pass);
    const controls = await runVisibleControls(pass.session);
    await finishVisible(pass, report, fonts, controls);
  });
}

export const replayPasses = {
  visible: (pass: Pass) => runVisible(pass, false),
  soak: (pass: Pass) => runVisible(pass, true),
  recover({session}: Pass, mode: RecoveryMode): Promise<Parameters<Observers['recovery']>[0]> {
    return withInstalledProbe(session, null, () => session.commands.recovery({...session, mode}));
  }
};

/** Example: a hidden replay reports its recovery once the observation has finished. */
export async function dispatchPass(
  pass: Pass,
  passes: typeof replayPasses,
  mode: RecoveryMode | '--soak' | undefined,
  onRecovery: Observers['recovery']
) {
  if (!mode) return passes.visible(pass);
  if (mode === '--soak') return passes.soak(pass);
  onRecovery(await passes.recover(pass, mode));
}
