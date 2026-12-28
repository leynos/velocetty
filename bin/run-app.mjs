/** @file Start electronmon with the same Linux display policy as the packaged GUI. */
import {displayArguments} from '../build/linux/hyper-ozone.mjs';

process.env.ELECTRONMON_LOGLEVEL = 'error';
const args = ['dist/app', ...process.argv.slice(2)];
const launch = process.platform === 'linux' ? await displayArguments(process.env, args) : args;
process.argv.splice(2, process.argv.length - 2, ...launch);
await import('../node_modules/electronmon/bin/cli.js');
