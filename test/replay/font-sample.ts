/** @file Temporarily mount a glyph sample and remove it even if the font inspection fails. */
import type {Page} from 'playwright';
import {readFontOptions} from './probe';

/** Example: mountAndRemoveFontSample(page) resolves the terminal font stack against representative trace glyphs. */
export async function mountAndRemoveFontSample(page: Page) {
  const session = await page.context().newCDPSession(page);
  try {
    await page.evaluate(
      async ({fontFamily, fontSize}) => {
        const sample = document.createElement('span');
        sample.id = 'baud-font-sample';
        sample.textContent = 'READY UTF-8: é🦀';
        Object.assign(sample.style, {position: 'fixed', opacity: '0', fontFamily, fontSize: `${fontSize}px`});
        document.body.append(sample);
        await document.fonts.ready;
      },
      await readFontOptions(page)
    );
    await session.send('DOM.enable');
    await session.send('CSS.enable');
    const {root} = await session.send('DOM.getDocument');
    const {nodeId} = await session.send('DOM.querySelector', {nodeId: root.nodeId, selector: '#baud-font-sample'});
    const {fonts} = await session.send('CSS.getPlatformFontsForNode', {nodeId});
    return fonts;
  } finally {
    await page.evaluate(() => document.querySelector('#baud-font-sample')?.remove()).finally(() => session.detach());
  }
}
