/** @file Ask main for the configured bell only. Renderer paths are never forwarded. */
import {bridge} from '../transport/window-bridge';

/** Example: a missing configured sound resolves to null. */
export const getBase64FileData = (_filePath: string) => bridge().readBell();
