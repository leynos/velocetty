/** @file Map visible update notices before plug-ins decorate notification props. */
import type {HyperState} from '../../typings/hyper';

type UpdateFields = Pick<HyperState['ui'], 'updateVersion' | 'updateNotes' | 'updateReleaseUrl' | 'updateCanInstall'>;

/** Example: null release notes supply an own updateNote key with value undefined. */
export function mapUpdateNotification(ui: UpdateFields) {
  return {
    updateShowing: true,
    updateVersion: ui.updateVersion,
    updateNote: ui.updateNotes?.split('\n')[0],
    updateReleaseUrl: ui.updateReleaseUrl,
    updateCanInstall: ui.updateCanInstall
  };
}
