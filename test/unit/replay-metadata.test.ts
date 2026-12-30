/**
 * @file Verify metadata reads use explicit inputs and reject a missing window.
 * These tests exercise the main-process adapter and renderer-snapshot path in
 * `metrics.ts`, protecting the replay's metadata query boundary.
 */
import {expect, test} from 'bun:test';
import {fileURLToPath} from 'node:url';
import type {ElectronApplication} from 'playwright';
import {z} from 'zod';
import {metadata, createMetadataReader, readElectronMetrics, type MetadataInput} from '../replay/metrics';

type MetadataRuntime = {
  app: {
    getAppMetrics: () => Array<{memory: {workingSetSize: number}}>;
    getLocale: () => string;
    commandLine: {getSwitchValue: (name: string) => string};
    getGPUFeatureStatus: () => Record<string, string>;
  };
  screen: {getPrimaryDisplay: () => {size: {width: number; height: number}; scaleFactor: number}};
  BrowserWindow: {
    getAllWindows: () => Array<{getContentSize: () => number[]; sessions: Map<string, unknown>}>;
  };
};

function applicationDouble(runtime: MetadataRuntime, beforeEvaluate: () => void = () => {}) {
  let receivedInput: MetadataInput | undefined;
  const loads: string[] = [];
  const applicationValue = {
    evaluateHandle: async <Result>(callback: (source: MetadataRuntime, file: string) => Result, file: string) => {
      loads.push(file);
      return callback(runtime, file);
    },
    evaluate: async <Result>(
      callback: (source: MetadataRuntime, input: MetadataInput) => Result,
      input: MetadataInput
    ) => {
      beforeEvaluate();
      receivedInput = input;
      return callback(runtime, input);
    }
  };
  const application = z
    .custom<ElectronApplication>((candidate) => z.object({evaluate: z.function()}).safeParse(candidate).success)
    .parse(applicationValue);
  return {application, loads, receivedInput: () => receivedInput};
}

const rendererUtilsPath = fileURLToPath(new URL('../../app/utils/renderer-utils.ts', import.meta.url));

const runtime = {
  app: {
    getAppMetrics: () => [],
    getLocale: () => 'en-US',
    commandLine: {getSwitchValue: () => 'swiftshader'},
    getGPUFeatureStatus: () => ({})
  },
  screen: {getPrimaryDisplay: () => ({size: {width: 640, height: 480}, scaleFactor: 1})},
  BrowserWindow: {getAllWindows: () => [{getContentSize: () => [540, 380], sessions: new Map()}]}
};

test('metadata forwards its explicit LANG input to the main-process callback', async () => {
  const {application, loads, receivedInput} = applicationDouble(runtime);
  const input = {rendererUtilsPath, lang: 'C.UTF-8'};

  const result = await metadata(application, input);

  await metadata(application, {...input, lang: 'C'});
  expect(receivedInput()).toMatchObject({lang: 'C'});
  expect(loads).toEqual([rendererUtilsPath]);
  expect(result).toMatchObject({lang: 'C.UTF-8', viewport: [540, 380]});
});

test('metadata reads changing runtime values in one coherent evaluation', async () => {
  let evaluation = 0;
  const changing = {
    ...runtime,
    app: {
      ...runtime.app,
      getAppMetrics: () => [{memory: {workingSetSize: evaluation}}],
      getLocale: () => `epoch-${evaluation}`
    },
    screen: {getPrimaryDisplay: () => ({size: {width: 640 + evaluation, height: 480}, scaleFactor: 1})},
    BrowserWindow: {
      getAllWindows: () => [{getContentSize: () => [540 + evaluation, 380], sessions: new Map()}]
    }
  };
  const {application} = applicationDouble(changing, () => {
    evaluation += 1;
  });
  const input = {rendererUtilsPath, lang: 'C.UTF-8'};
  for (const expected of [1, 2]) {
    const sample = await metadata(application, input);
    expect(evaluation).toBe(expected);
    expect(sample).toMatchObject({
      locale: `epoch-${expected}`,
      memory: [expected],
      viewport: [540 + expected, 380],
      display: {size: {width: 640 + expected, height: 480}}
    });
  }
});

test('metadata reports a named error when Electron has no BrowserWindow', async () => {
  const withoutWindow = {
    ...runtime,
    BrowserWindow: {getAllWindows: () => []}
  };
  const {application} = applicationDouble(withoutWindow);

  await expect(metadata(application, {rendererUtilsPath, lang: 'C.UTF-8'})).rejects.toMatchObject({
    name: 'ReplayMetadataWindowMissingError',
    message: 'No BrowserWindow available for replay metadata'
  });
});

test('metadata uses the supplied renderer snapshot without rereading Electron', async () => {
  const {application, loads} = applicationDouble(runtime);
  const input = {rendererUtilsPath, lang: 'C.UTF-8'};
  const snapshot = await readElectronMetrics(application, input);
  const read = createMetadataReader(async () => ({
    ...snapshot,
    rendererTypes: {first: 'WebGL', second: 'WebGL'},
    sessions: ['first']
  }));
  const substitute = {...input, rendererUtilsPath: 'not-a-module'};
  const first = await read(application, substitute);
  expect(first).toMatchObject({unownedWebGL: 1});
  expect(await read(application, substitute)).toEqual(first);
  expect(loads).toEqual([rendererUtilsPath]);
});
