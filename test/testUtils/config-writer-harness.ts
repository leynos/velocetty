/** @file Shared in-memory harness for config writer tests. */
import {
  type ConfigWriteGuard,
  type ConfigWriterDependencies,
  lastPathSegment
} from '../../app/config/config-file-writer';
import {createConfigMetrics, type ConfigCounters} from '../../app/config/config-metrics';
import {checkWritePolicy} from '../../app/settings/settings-write-policy';
import {createMemoryConfigFileSystem, type MemoryConfigFileSystem} from './config-file-port';

export const guard: ConfigWriteGuard = {
  checkPolicy: (segments, value) => checkWritePolicy(lastPathSegment(segments), value)
};

export type Harness = {
  readonly port: MemoryConfigFileSystem;
  readonly dependencies: ConfigWriterDependencies;
  readonly revision: () => number;
  readonly lastHash: () => string | null;
  readonly logs: () => readonly string[];
  readonly counters: () => ConfigCounters;
};

export const createHarness = (): Harness => {
  const port = createMemoryConfigFileSystem();
  let revision = 0;
  let lastHash: string | null = null;
  const logs: string[] = [];
  const metrics = createConfigMetrics();
  const dependencies: ConfigWriterDependencies = {
    ports: {
      fileSystem: port,
      sleep: async () => {
        await Promise.resolve();
      },
      platform: 'linux',
      processId: () => 42,
      newWriteToken: () => `${process.pid}-test`
    },
    reporting: {
      log: (message) => {
        logs.push(message);
      },
      metrics
    },
    revision: {
      nextRevision: () => {
        revision += 1;
        return revision;
      },
      currentRevision: () => revision,
      recordWrittenText: (text) => {
        lastHash = text;
      }
    }
  };
  return {
    counters: () => metrics.snapshot(),
    dependencies,
    lastHash: () => lastHash,
    logs: () => logs,
    port,
    revision: () => revision
  };
};
