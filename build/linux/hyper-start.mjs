/** @file Replace the packaged Linux launcher with Electron, preserving its PID, arguments and sandbox. */
import {displayArguments} from './hyper-ozone.mjs';

// Only this launcher runs in Node mode. The separate CLI already bypasses it.
delete process.env.ELECTRON_RUN_AS_NODE;
const args = await displayArguments(process.env, process.argv.slice(2));
process.execve(process.execPath, [process.execPath, ...args], process.env);
