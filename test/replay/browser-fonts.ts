/**
 * @file Connect the terminal font options to Playwright's temporary font measurement.
 * Both run.ts and recovery.ts use this adapter to put the sample in the same document as the measured terminal.
 */
import type {Page} from 'playwright';
import {type FontOptions, createFontSampleEvaluator, createFontSampleSession, withFontSample} from './font-sample';
import {readFontOptions} from './probe';

/** Example: measure the mounted terminal before comparing its glyphs with the baseline. */
export async function mountMeasureAndRemoveFontSample(page: Page, text?: string, style?: FontOptions['style']) {
  const {fontFamily, fontSize} = await readFontOptions(page);
  if (!fontFamily || !fontSize) throw new Error('Missing mounted terminal font settings');
  return withFontSample({
    evaluate: createFontSampleEvaluator(page),
    createSession: () => createFontSampleSession(page),
    fontOptions: {fontFamily, fontSize, text, style}
  });
}
