/** @file Ask main for the configured bell only. Renderer paths are never forwarded. */
import {readBell} from '../transport/file-transport';

/** Example: a missing configured sound resolves to null. */
export const getBase64FileData = (_filePath: string) => readBell();
