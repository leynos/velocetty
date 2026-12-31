/**
 * @file Read display settings before replay-passes mounts the font sample.
 * Retain the combined observation before environment-verdict can reject it.
 */
import {verifyVisualEnvironment} from './environment-verdict';
import type {Session} from './replay-passes';
import type {replayEvidence} from './run-evidence';

/** Example: readDisplay(session) obtains geometry without mounting a font probe. */
export async function readDisplay(
  session: Pick<Session, 'app' | 'page' | 'lang' | 'rendererUtilsPath'> & {
    visible: {reader: Pick<Session['visible']['reader'], 'metadata' | 'scale'>};
  }
) {
  const {display, viewport, angle} = await session.visible.reader.metadata(session.app, {
    rendererUtilsPath: session.rendererUtilsPath,
    lang: session.lang
  });
  const scale = await session.visible.reader.scale(session.page);
  return {display: {...display.size, scaleFactor: display.scaleFactor}, viewport, angle, scale};
}

/** Example: retainAndVerifyEnvironment records an unexpected viewport before rejecting it. */
export async function retainAndVerifyEnvironment(
  visual: Awaited<ReturnType<typeof readDisplay>> & {
    fonts: Awaited<ReturnType<Session['visible']['commands']['fonts']>>;
  },
  reference: Session['visible']['references']['visualEnvironment'],
  evidence: Pick<ReturnType<typeof replayEvidence>, 'visualEnvironment'>
) {
  await evidence.visualEnvironment(visual);
  verifyVisualEnvironment(visual, reference);
}
