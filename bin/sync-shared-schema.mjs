#!/usr/bin/env bun
/** @file Syncs shared schema artefacts into the legacy app config location. */
/*
 * Both schemas are copied so the packaged application can place the config
 * schema and the keybindings schema beside the files they describe.
 */
import {copyFileSync, mkdirSync} from 'node:fs';
import path from 'node:path';

const syncDirectory = path.resolve(import.meta.dirname, '../shared/schemas');
const targetDirectory = path.resolve(import.meta.dirname, '../app/config');
const schemaNames = ['schema.json', 'keybindings.schema.json'];

mkdirSync(targetDirectory, {recursive: true});
for (const schemaName of schemaNames) {
  copyFileSync(path.join(syncDirectory, schemaName), path.join(targetDirectory, schemaName));
}

// The packaged CommonJS app cannot resolve the renderer's @shared alias.
for (const [source, target] of [
  ['requests.ts', 'commands.ts'],
  ['events.ts', 'events.ts'],
  ['window-channels.ts', 'window-channels.ts']
]) {
  copyFileSync(
    path.resolve(import.meta.dirname, '../shared/src/ipc', source),
    path.resolve(import.meta.dirname, '../app/ipc', target)
  );
}
