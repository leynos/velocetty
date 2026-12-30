/**
 * @file Replay the Chafa traces in fixtures/chafa/manifest.json from generate-chafa.ts.
 * The Linux play-in-pty.py probe launches this player through BAUD_BUN and BAUD_PLAY.
 */
import {parsePlayerOptions} from './chafa-options';
import {loadFrames} from './chafa-manifest';
import path from 'node:path';

type Playback = Readonly<{
  frames: readonly Readonly<{bytes: Uint8Array; label: string}>[];
  periodMs: number;
  durationSeconds: number;
  now: () => number;
  sleep: (periodMs: number) => Promise<void>;
  write: (chunk: string | Uint8Array) => void;
}>;

type VerifiedFrame = Awaited<ReturnType<typeof loadFrames>>[number];

/** Example: zoom 2 and symbol quad produce the label BAUD-CHAFA-2-QUAD. */
export function labelFrame({bytes, zoom, symbol}: VerifiedFrame) {
  return {bytes, label: `BAUD-CHAFA-${zoom}-${symbol.toUpperCase()}`};
}

function playbackDeadline({durationSeconds, now}: Playback) {
  return durationSeconds === 0 ? 0 : now() + durationSeconds * 1000;
}

/** Example: durationSeconds 0 emits every verified frame once, then the final count. */
export async function playFrames(playback: Playback) {
  const {frames, periodMs, now, sleep, write} = playback;
  if (frames.length === 0) throw new Error('No Chafa frames to play');
  const deadline = playbackDeadline(playback);
  let played = 0;
  do {
    for (const {bytes, label} of frames) {
      // Reset the viewport for each frame so crops are attributable to one trace.
      write('\x1B[H\x1B[2J');
      write(bytes);
      write(`\x1B[20;1H${label}\x1B[K`);
      played++;
      await sleep(periodMs);
      if (deadline !== 0 && now() >= deadline) break;
    }
  } while (deadline !== 0 && now() < deadline);
  write(`\x1B[21;1HBAUD-CHAFA-FINAL-${played}\x1B[K\n`);
}

async function main() {
  const options = parsePlayerOptions(process.argv.slice(2));
  const frames = await loadFrames(path.resolve(import.meta.dir, 'fixtures/chafa'));
  await playFrames({
    ...options,
    frames: frames.map((frame) => labelFrame(frame)),
    now: () => performance.now(),
    sleep: (ms) => Bun.sleep(ms),
    write: (chunk) => process.stdout.write(chunk)
  });
}

if (import.meta.main) await main();
