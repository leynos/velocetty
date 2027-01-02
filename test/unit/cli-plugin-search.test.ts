/** @file Check registry query parameters and decoding with an offline reader. */
import {expect, test} from 'bun:test';
import {searchPlugins} from '../../cli/plugin-search';

for (const [pattern, prefix] of [
  [undefined, ''],
  ['theme', 'theme+']
] as const) {
  test(`registry search for ${pattern ?? 'all plugins'} preserves the keyword filter`, async () => {
    const urls: string[] = [];
    const search = searchPlugins(async (url) => {
      urls.push(url);
      return JSON.stringify({results: [{package: {name: 'one', description: 'sample'}}, {package: {name: 'two'}}]});
    });
    expect(await search(pattern)).toEqual([
      {name: 'one', description: 'sample'},
      {name: 'two', description: ''}
    ]);
    expect(urls).toEqual([`https://api.npms.io/v2/search?q=${prefix}keywords:hyper-plugin,hyper-theme&size=250`]);
  });
}

for (const response of ['{', '{}', '{"results":[{"package":{"name":42}}]}']) {
  test(`registry search rejects malformed response ${response}`, async () => {
    const search = searchPlugins(async () => response);
    await expect(search()).rejects.toThrow();
  });
}
