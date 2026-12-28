/**
 * @file Own the single CSS inspection lifecycle for the main process.
 * start.ts injects its reader into IPC and starts inspection after onApp.
 * The synchronous remote plugins module must expose that same reader.
 */
import {createPluginCssAdvice} from './plugin-css-advice';

export const pluginCssAdvice = createPluginCssAdvice();
