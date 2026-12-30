/** @file Read the published OSC progress example as data for unit and packaged tests. */
import {readFileSync} from 'node:fs';

/** Return the displayed and cleared reports, for example ['1;35', '0']. */
export function guideProgressReports(guide = readFileSync('docs/users-guide.md', 'utf8')) {
  const [start, delay, clear] = exampleLines(guide);
  if (delay !== 'sleep 2') throw new Error('Invalid progress delay');
  return [report(start), report(clear)] as const;
}

function exampleLines(guide: string) {
  const section = guide.replaceAll('\r\n', '\n').split('## Program-reported progress\n').at(1)?.split('\n## ').at(0);
  const marker = '<!-- tested-example: terminal-progress -->';
  if (!section) throw new Error('Missing progress section');
  if (guide.split(marker).length !== 2 || section.split('```').length !== 3) {
    throw new Error('Expected one marked progress example');
  }

  return extractCommands(section, marker);
}

function extractCommands(section: string, marker: string) {
  // Parse only the documented printf operands. Never execute a Markdown fence.
  const block = section.split(marker + '\n```bash\n').at(1);
  if (!block) throw new Error('Missing progress example');
  return commands(block);
}

function commands(block: string) {
  const lines = block.split('\n');
  if (lines[3] !== '```') throw new Error('Unterminated progress example');
  return lines;
}

function report(command: string | undefined) {
  const payload = command?.match(/^printf '\\033\]9;4;([0-9;]+)\\007'$/u)?.[1];
  if (!payload) throw new Error('Expected a literal OSC 9;4 printf command');
  return payload;
}
