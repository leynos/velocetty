/** @file Hash replay evidence independently of the browser and terminal. */
import {createHash} from 'node:crypto';
/** Example: digest(frame) computes a stable picture identifier. */
export const digest = (data: Uint8Array) => createHash('sha256').update(data).digest('hex');
