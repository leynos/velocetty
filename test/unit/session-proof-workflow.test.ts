/** @file Check that editing the batching policy alone triggers its proof gate. */
import {expect, test} from 'bun:test';

test('the Proofs pull request filter includes the PTY batching source', async () => {
  const workflow = Bun.file(new URL('../../.github/workflows/proofs.yml', import.meta.url));
  const definition: unknown = Bun.YAML.parse(await workflow.text());
  expect(definition).toMatchObject({
    on: {pull_request: {paths: expect.arrayContaining(['app/session-batch-policy.ts'])}}
  });
});
