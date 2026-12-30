/** @file Prove that an off-centre overlay cannot pass the Settings button hit check. */
import {expect, test} from 'playwright/test';
import {firstBlockedButtonPoint} from './settings-layout';

test('a corner overlay inside the rounded hit target is detected even when the centre works', async ({page}) => {
  await page.setContent(
    '<button style="position:fixed;left:10px;top:10px;width:150px;height:28px;border-radius:6px">Open config file</button>'
  );
  const button = page.getByRole('button');
  expect(await button.evaluate(firstBlockedButtonPoint)).toBeNull();
  await page.evaluate(() => {
    const overlay = document.createElement('div');
    overlay.style.cssText = 'position:fixed;left:151px;top:12px;width:4px;height:4px';
    document.body.append(overlay);
  });
  expect(await button.evaluate((element) => element.contains(document.elementFromPoint(85, 24)))).toBe(true);
  expect(await button.evaluate(firstBlockedButtonPoint)).not.toBeNull();
});
