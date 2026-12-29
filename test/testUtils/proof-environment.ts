/** @file Keep proof guard fixtures independent of the invoking checkout and real verifier. */
/**
 * Git variables that would point a fixture at the outer repository.
 *
 * Git exports `GIT_DIR` to hooks, so a test that runs under the pre-push hook
 * would otherwise make the fixture's `git diff` inspect the real worktree.
 */
const GIT_ENV_KEYS = [
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_INDEX_FILE',
  'GIT_OBJECT_DIRECTORY',
  'GIT_COMMON_DIR',
  'GIT_PREFIX'
] as const;

/** Copies the environment without the variables that bind it to a repository. */
export const withoutGitEnv = (env: NodeJS.ProcessEnv): NodeJS.ProcessEnv => {
  const cleaned = {...env};
  for (const key of GIT_ENV_KEYS) {
    delete cleaned[key];
  }
  return cleaned;
};

export const standaloneProof = 'app/session-batch-policy.dfy';

/** Example: dafnyStub(0) simulates a vacuous standalone verification. */
export const dafnyStub = (count: number) => `#!/usr/bin/env bash
if [[ "$1" == --version ]]; then echo 4.11.0; exit 0; fi
[[ "$1" == verify && "$2" == ${standaloneProof} ]] || exit 1
echo "Dafny program verifier finished with ${count} verified, 0 errors"
`;
