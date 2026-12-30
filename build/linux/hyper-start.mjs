/** @file Replace the packaged Linux launcher with Electron, preserving its PID, arguments and sandbox. */
import {resolveDisplayLaunch} from './hyper-ozone.mjs';

// Only this launcher runs in Node mode. The separate CLI already bypasses it.
delete process.env.ELECTRON_RUN_AS_NODE;
const launch = await resolveDisplayLaunch(process.env, process.argv.slice(2));
if (launch.failure) console.warn('[velocetty-display] socket probe:', launch.failure);
process.execve(process.execPath, [process.execPath, ...launch.args], launch.env);
