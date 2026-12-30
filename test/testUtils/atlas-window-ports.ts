/** @file Build purpose-shaped atlas terminal, pane, and renderer test fakes. */
import type {Page} from 'playwright';
import type {InactiveRendererPorts} from '../replay/atlas-queries';
import type {RestoreSplit, WaitForAtlasCondition} from '../replay/atlas-commands';
import type {AtlasWindowOptions, Grid} from './atlas-window-types';

type PageEvaluator = Pick<Page, 'evaluate'>;

export function createAtlasTerminalFake(events: unknown[]) {
  return {
    paint: async (_page: PageEvaluator, data: string) => {
      events.push(data);
    },
    clearAtlas: async (_page: PageEvaluator) => {
      events.push('clear');
    },
    matchGrid: async (_page: PageEvaluator, {cols, rows}: Grid) => {
      events.push({cols, rows});
    }
  };
}

export function createAtlasPaneFake(events: unknown[]) {
  return {
    obscure: async (): Promise<RestoreSplit> => {
      events.push('Control+Shift+E');
      return async () => {
        events.push('Control+Shift+W');
      };
    },
    openSplit: async (_page: Page) => {
      events.push('Control+Shift+E');
    }
  };
}

export function createAtlasRendererFake(options: AtlasWindowOptions, events: unknown[]) {
  const inactive: InactiveRendererPorts = {
    liveContexts: async () => Number(options.renderer === 'webgl'),
    hasDomRows: async () => options.renderer === 'dom'
  };
  return {
    inactive,
    waitForFallback: async (_page: Page, _wait?: WaitForAtlasCondition) => {
      events.push('reacquired', 'yielded');
    }
  };
}
