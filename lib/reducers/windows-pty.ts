/** @file Select the terminal backend using only configuration action data. */
import {isBoolean} from '@shared/types/guards';

/** Example: build 18309 defaults to ConPTY unless the profile opts out. */
export function windowsPtyConfig(preference: unknown, buildNumber?: number) {
  if (!buildNumber || buildNumber < 0) return {};
  if (!Number.isSafeInteger(buildNumber)) return {};
  const useConpty = isBoolean(preference) ? preference : buildNumber >= 18_309;
  return {windowsPty: {backend: useConpty ? 'conpty' : 'winpty', buildNumber}} as const;
}
