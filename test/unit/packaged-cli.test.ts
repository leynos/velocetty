/** @file Preserve package ownership of the CLI and distinguish absence from failed lookup. */
import {expect, test} from 'bun:test';
import {hasPackagedLink} from '../../app/utils/packaged-cli';

const script = '/opt/Hyper/resources/bin/hyper';

test('recognizes only the package link for this installation', async () => {
  const read = async (name: string) => {
    expect(name).toBe('/usr/bin/hyper');
    return script;
  };
  expect(await hasPackagedLink(script, read)).toBe(true);
  expect(await hasPackagedLink('/another/installation', read)).toBe(false);
});

for (const code of ['ENOENT', 'EINVAL', 'EACCES']) {
  test(`distinguishes a missing link from a lookup error for ${code}`, async () => {
    const cause = Object.assign(new Error('link lookup'), {code});
    const result = hasPackagedLink(script, async () => {
      throw cause;
    });
    if (code === 'EACCES') await expect(result).rejects.toBe(cause);
    else expect(await result).toBe(false);
  });
}
