/** @file Coordinates terminal visibility policy through injected output and host ports. */
import type {TerminalOutput} from './terminal-output';
import {shouldRestoreOutput} from './output-restore-barrier';
import {observeOutputVisibility, type OutputVisibilitySource} from './output-visibility';

type OutputVisibilityState = {
  uid: string;
  output?: Pick<TerminalOutput, 'updateVisibility'> | undefined;
  isActiveRootGroup: boolean;
  isSettingsSurfaceActive?: boolean | undefined;
};
export type OutputVisibilityController = {
  sync(state: OutputVisibilityState): void;
  observe(sync: () => void): () => void;
};
type VisibilityControllerPorts = {
  source: OutputVisibilitySource;
  requestRestore(uid: string, token: number): void;
};

/** Keeps component lifecycles free of visibility policy and host commands.
 * Example: controller.sync({uid, output, isActiveRootGroup: true}).
 */
export const createOutputVisibilityController = ({
  source,
  requestRestore
}: VisibilityControllerPorts): OutputVisibilityController => ({
  sync({uid, output, isActiveRootGroup, isSettingsSurfaceActive}) {
    output?.updateVisibility(
      shouldRestoreOutput({documentHidden: source.isDocumentHidden(), isActiveRootGroup, isSettingsSurfaceActive}),
      (token) => requestRestore(uid, token)
    );
  },
  observe(sync) {
    return observeOutputVisibility(source, sync);
  }
});
