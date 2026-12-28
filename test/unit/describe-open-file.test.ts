/** @file Distinguish filesystem failures without sending local paths to the renderer. */
import {expect, test} from 'bun:test';
import {describeOpenFile} from '../../app/utils/describe-open-file';

test('describe the actual directory only after a successful inspection', async () => {
  expect(await describeOpenFile(import.meta.dir)).toEqual({kind: 'described', directory: true, executable: false});
});

for (const [code, kind] of Object.entries({
  ENOENT: 'missing',
  EACCES: 'denied',
  EPERM: 'denied',
  EIO: 'unavailable'
} as const)) {
  test('classify ' + code + ' without including the path', async () => {
    const inspect = () => {
      throw Object.assign(new Error('private location'), {code});
    };
    expect(await describeOpenFile('private location', inspect)).toEqual({kind});
  });
}
