/** @file Development-only external host launcher. Pass an absolute executable and --replay or --live. */
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import path from 'node:path';
import {withSite} from './site';

const [executable, mode, renderer, ...rest] = process.argv.slice(2);
if (!executable || !path.isAbsolute(executable))
  throw new Error('Pass an absolute path to the foreground host executable');
if (mode !== '--replay' && mode !== '--live') throw new Error('Select --replay or --live');
if (rest.length > 0 || (renderer && renderer !== '--webgl')) throw new Error('Only --webgl is supported');

await withSite(mode === '--live', async (origin, grants) => {
  const url = origin + '/index.html' + (renderer ? '?renderer=webgl' : '');
  const child = spawn(executable, [url], {stdio: ['pipe', 'inherit', 'inherit']});
  const closed = once(child, 'close');
  let deadline: NodeJS.Timeout | undefined;
  function stop() {
    if (deadline) return;
    child.kill('SIGTERM');
    deadline = setTimeout(() => child.kill('SIGKILL'), 3000);
  }
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  try {
    child.stdin.on('error', stop);
    child.stdin.end(grants.length > 0 ? JSON.stringify({origin, grants}) + '\n' : '');
    const [status] = await closed;
    if (status !== 0) throw new Error('Fixture host did not exit cleanly');
  } finally {
    process.off('SIGINT', stop);
    process.off('SIGTERM', stop);
    clearTimeout(deadline);
  }
});
