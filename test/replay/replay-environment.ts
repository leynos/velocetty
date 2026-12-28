/** @file Capture the renderer environment and verify it against the calibrated reference. */
import {verifyVisualEnvironment} from './environment-verdict';
import type {Session} from './replay-passes';
import type {replayEvidence} from './run-evidence';

/** Example: retainAndVerifyEnvironment(session, evidence) records fonts and display before replay. */
export async function retainAndVerifyEnvironment(session: Session, evidence: ReturnType<typeof replayEvidence>) {
  const {display, viewport, angle} = await session.visible.reader.metadata(session.app, {
    rendererUtilsPath: session.rendererUtilsPath,
    lang: session.lang
  });
  const scale = await session.visible.reader.scale(session.page);
  const fonts = await session.visible.commands.fonts(session.page);
  const visual = {display: {...display.size, scaleFactor: display.scaleFactor}, viewport, angle, scale, fonts};
  await evidence.visualEnvironment(visual);
  verifyVisualEnvironment(visual, session.visible.references.visualEnvironment);
  return fonts;
}
