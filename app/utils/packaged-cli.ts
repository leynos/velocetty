/** @file Check whether a system package already supplies the CLI for this installation. */
import {errorCode} from './error-code';

export const defaultPackagedLinkPath = '/usr/bin/hyper';

/** Example: a link to another installation leaves the local CLI policy unchanged. */
export async function hasPackagedLink(
  script: string,
  readLink: (name: string) => Promise<string>,
  packagedLinkPath = defaultPackagedLinkPath
): Promise<boolean> {
  try {
    return (await readLink(packagedLinkPath)) === script;
  } catch (error) {
    if (['ENOENT', 'EINVAL'].includes(errorCode(error) ?? '')) return false;
    throw error;
  }
}
