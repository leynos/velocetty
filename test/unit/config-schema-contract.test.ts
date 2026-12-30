/** @file Guards generated JSON schema constraints for configuration contracts. */
import {expect, test} from 'bun:test';
import fs from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {isJsonObject, isJsonValue, type JsonObject, type JsonValue} from '@shared/types/json';

const schemaFiles = ['app/config/schema.json', 'shared/schemas/schema.json'] as const;

const parseSchema = (raw: string, workspaceRelativePath: string): JsonValue => {
  const parsed: unknown = JSON.parse(raw);
  if (!isJsonValue(parsed)) {
    throw new Error(`Expected JSON-compatible content in ${workspaceRelativePath}.`);
  }
  return parsed;
};

// Postinstall rewrites both files before CI runs. Read HEAD in CI, and the
// proposed commit from the local index to validate schema changes before commit.
const readTrackedSchema = (file: (typeof schemaFiles)[number]): JsonValue => {
  const revision = process.env.CI ? 'HEAD' : '';
  const blob = Bun.spawnSync(['git', 'cat-file', 'blob', `${revision}:${file}`]);
  expect(blob.exitCode, blob.stderr.toString()).toBe(0);
  return parseSchema(blob.stdout.toString(), file);
};

test('schema generation starts from the shared contract and preserves the runtime copy', async () => {
  const {scripts} = await import('../../package.json');
  expect(scripts['generate-schema']).toContain('typescript-json-schema ./shared/src/types/config.ts rawConfig');
  expect(scripts['generate-schema']).not.toContain('typings/config.d.ts');
  const [shared, runtime] = await Promise.all([
    readJsonFile('shared/schemas/schema.json'),
    readJsonFile('app/config/schema.json')
  ]);
  expect(runtime).toEqual(shared);
});

test('the shared rawConfig generator reproduces both tracked schemas', async () => {
  const {scripts} = await import('../../package.json');
  const [generator] = scripts['generate-schema'].split(' && ');
  const args = generator.split(' ');
  const output = args.indexOf('-o');
  expect(output).toBeGreaterThan(0);
  expect(args[output + 1]).toBe('./shared/schemas/schema.json');
  const directory = await fs.mkdtemp(path.join(tmpdir(), 'config-contract-'));
  try {
    const target = path.join(directory, 'schema.json');
    args[output + 1] = target;
    const result = Bun.spawnSync(args);
    expect(result.exitCode, result.stderr.toString()).toBe(0);
    const generated = parseSchema(await fs.readFile(target, 'utf8'), target);
    expect(generated).toEqual(await readJsonFile('shared/schemas/schema.json'));
    for (const file of schemaFiles) {
      expect(readTrackedSchema(file), file).toEqual(generated);
    }
  } finally {
    await fs.rm(directory, {recursive: true, force: true});
  }
}, 30_000);

const readJsonFile = async (workspaceRelativePath: string): Promise<JsonValue> => {
  const filePath = path.join(process.cwd(), workspaceRelativePath);
  const raw = await fs.readFile(filePath, 'utf8');
  return parseSchema(raw, workspaceRelativePath);
};

const processArrayNode = (current: JsonValue[], stack: JsonValue[]): void => {
  for (const entry of current) {
    stack.push(entry);
  }
};

const isContextCapSchema = (key: string, value: JsonValue): value is JsonObject =>
  key === 'webGLRendererMaxContexts' && isJsonObject(value);

const processObjectNode = (current: JsonObject, stack: JsonValue[], matches: JsonObject[]): void => {
  for (const [key, value] of Object.entries(current)) {
    if (isContextCapSchema(key, value)) {
      matches.push(value);
    }
    stack.push(value);
  }
};

const collectContextCapSchemas = (node: JsonValue): JsonObject[] => {
  const matches: JsonObject[] = [];
  const stack: JsonValue[] = [node];

  while (stack.length > 0) {
    const current = stack.pop();
    if (Array.isArray(current)) {
      processArrayNode(current, stack);
      continue;
    }

    if (!isJsonObject(current)) {
      continue;
    }

    processObjectNode(current, stack, matches);
  }

  return matches;
};

test('generated config schemas enforce webGLRendererMaxContexts as integer >= 1', async () => {
  const schemaResults = await Promise.allSettled(
    schemaFiles.map(async (schemaFile) => ({
      schemaFile,
      schemaRoot: await readJsonFile(schemaFile)
    }))
  );

  for (const [index, result] of schemaResults.entries()) {
    const schemaFile = schemaFiles[index];
    if (result.status !== 'fulfilled') {
      throw new Error(`Failed to read schema file "${schemaFile}": ${String(result.reason)}`);
    }
    const schemaRoot = result.value.schemaRoot;
    const contextCaps = collectContextCapSchemas(schemaRoot);

    expect(contextCaps.length).toBe(2);

    for (const contextCap of contextCaps) {
      expect(contextCap.type).toBe('integer');
      expect(contextCap.minimum).toBe(1);
    }
  }
});
