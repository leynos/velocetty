/** @file Start electronmon with the same Linux display policy as the packaged GUI. */
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

import {resolveDisplayLaunch} from '../build/linux/hyper-ozone.mjs';

const args = ['dist/app', ...process.argv.slice(2)];
const launch = process.platform === 'linux' ? await resolveDisplayLaunch(process.env, args) : {args, env: process.env};
if (launch.failure) console.warn('[velocetty-display] socket probe:', launch.failure);
const cli = fileURLToPath(new URL('../node_modules/electronmon/bin/cli.js', import.meta.url));
const child = spawnSync(process.execPath, [cli, ...launch.args], {
  env: {...launch.env, ELECTRONMON_LOGLEVEL: 'error'},
  stdio: 'inherit'
});
if (child.error) throw child.error;
process.exitCode = child.status ?? 1;
