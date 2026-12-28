/** @file Start electronmon with the same Linux display policy as the packaged GUI. */
import {resolveDisplayLaunch} from '../build/linux/hyper-ozone.mjs';

process.env.ELECTRONMON_LOGLEVEL = 'error';
const args = ['dist/app', ...process.argv.slice(2)];
const launch = process.platform === 'linux' ? await resolveDisplayLaunch(process.env, args) : {args, env: process.env};
if (launch.env.XDG_RUNTIME_DIR !== process.env.XDG_RUNTIME_DIR) {
  // electronmon inherits this runner; keep the WSLg correction inside its process tree.
  process.env.XDG_RUNTIME_DIR = launch.env.XDG_RUNTIME_DIR;
}
process.argv.splice(2, process.argv.length - 2, ...launch.args);
await import('../node_modules/electronmon/bin/cli.js');
