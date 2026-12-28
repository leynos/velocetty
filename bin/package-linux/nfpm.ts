/**
 * @file Check the version reported by the repository-local nFPM executable.
 * The installer verifies the archive digest. The packaging driver checks the installed version before writing.
 */
export type ProcessResult = Readonly<{success: boolean; stdout: string}>;

/** Example: reject a failed probe even when its partial stdout reports GitVersion: 2.49.0. */
export function verifyNfpmVersion({success, stdout}: ProcessResult) {
  if (!success || !/^GitVersion:[ \t]+2\.49\.0$/m.test(stdout)) {
    throw new Error('Expected nFPM 2.49.0 from sh bin/install-nfpm.sh');
  }
}
