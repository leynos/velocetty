/**
 * @file Hash replay evidence independently of the browser and terminal.
 * The fixture loader and screenshot checks use the same byte digest to identify a mismatch without storing extra copies.
 */
import {createHash} from 'node:crypto';
/** Example: digest(frame) computes a stable picture identifier. */
export const digest = (data: Uint8Array) => createHash('sha256').update(data).digest('hex');
