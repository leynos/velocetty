/** @file Parse forwarded renderer errors from decoded diagnostic lines without starting Electron. */
import {extractRendererErrorMessage, isNonCriticalRendererError} from './electron-e2e-helpers';

/** Example: criticalRendererErrors('[e2e] renderer-ready') returns an empty list. */
export const criticalRendererErrors = (output: string) =>
  output
    .split('\n')
    .filter((line) => line.includes('[e2e][renderer-error]') && line.trim().length > 0)
    .map((line) => extractRendererErrorMessage(line))
    .filter((message) => !isNonCriticalRendererError(message));
